use super::config::is_valid_public_ipv4;
use futures_util::future::join_all;
use igd_next::{
    PortMappingProtocol as Protocol, SearchOptions,
    aio::{
        Gateway,
        tokio::{Tokio, search_gateway},
    },
};
use serde::Serialize;
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::{process::Command, time::timeout};

type Igd = Gateway<Tokio>;

// Read-only. Never call Mappings::create, change the firewall, or expose a
// router address to the UI. UDP connect asks the OS for a route without
// transmitting packets. A route alone is not proof of Internet reachability.
pub(crate) async fn network_profile() -> serde_json::Value {
    let lan = super::config::lan_ips().into_iter().find(|ip| {
        !ip.is_loopback() && std::net::UdpSocket::bind((*ip, 0)).is_ok()
    });
    let v6_route = std::net::UdpSocket::bind("[::]:0")
        .and_then(|sock| {
            sock.connect("[2606:4700:4700::1111]:443")?;
            sock.local_addr()
        })
        .is_ok_and(|addr| matches!(addr.ip(), IpAddr::V6(ip) if ip.segments()[0] & 0xe000 == 0x2000));
    let gateway = match lan {
        Some(ip) => timeout(Duration::from_secs(4), discover(ip)).await.ok().flatten(),
        None => None,
    };
    let public_wan = match &gateway {
        Some(router) => router_ip(router).await.map(|ip| is_valid_public_ipv4(&ip)),
        None => None,
    };
    serde_json::json!({
        "lan": lan.is_some_and(|ip| ip.is_private()),
        "ipv6Route": v6_route,
        "gateway": gateway.is_some(),
        "publicWan": public_wan,
    })
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    supported: bool,
    pub router_wan_ip: String,
    is_cgnat_suspected: bool,
    mapped_ports: Vec<String>,
    failed_ports: Vec<String>,
    note: String,
}

pub struct Mappings {
    gateway: Option<Igd>,
    ports: Vec<(Protocol, u16)>,
    pub report: Report,
}

impl Mappings {
    pub async fn create(lan: Ipv4Addr, port: u16) -> Self {
        Self::map(discover(lan).await, lan, port).await
    }

    async fn map(gateway: Option<Igd>, lan: Ipv4Addr, port: u16) -> Self {
        let mut list = vec![
            (Protocol::TCP, port, "Web"),
            (Protocol::TCP, 7880, "LK-WS"),
            (Protocol::TCP, 7881, "LK-TCP"),
            (Protocol::UDP, 7882, "LK-UDP"),
            (Protocol::UDP, 3478, "TURN"),
        ];
        let mut seen = Vec::new();
        list.retain(|(protocol, port, _)| {
            if seen.contains(&(*protocol, *port)) {
                return false;
            }
            seen.push((*protocol, *port));
            true
        });
        let mut this = Self {
            gateway,
            ports: Vec::new(),
            report: Report::default(),
        };
        let report = &mut this.report;
        if let Some(router) = &this.gateway {
            report.supported = true;
            report.router_wan_ip = router_ip(router).await.unwrap_or_default();
            report.is_cgnat_suspected =
                !report.router_wan_ip.is_empty() && !is_valid_public_ipv4(&report.router_wan_ip);
            for (protocol, port, desc) in list {
                let label = format!("{protocol} {port}");
                let dest = SocketAddr::from((lan, port));
                if timeout(
                    Duration::from_millis(2200),
                    router.add_port(protocol, port, dest, 0, &format!("SyncStage3D-{desc}")),
                )
                .await
                .is_ok_and(|res| res.is_ok())
                {
                    this.ports.push((protocol, port));
                    report.mapped_ports.push(label);
                } else {
                    report.failed_ports.push(label);
                }
            }
            report.note = if report.is_cgnat_suspected {
                format!(
                    "检测到路由器 WAN IPv4 ({}) 属于非公网地址，可能存在上级 NAT；若外网连不上请改光猫桥接或联系宽带客服申请公网 IP",
                    report.router_wan_ip
                )
            } else if report.failed_ports.is_empty() {
                format!(
                    "路由器已接受 {} 项端口映射；外网可达性仍需异网设备验证。",
                    report.mapped_ports.len()
                )
            } else if !report.mapped_ports.is_empty() {
                format!(
                    "UPnP 已映射 {}；以下端口需在路由器手动放行：{}",
                    report.mapped_ports.join(", "),
                    report.failed_ports.join(", ")
                )
            } else {
                "路由器拒绝了 UPnP 映射，请在路由器后台手动配置以下端口转发".into()
            };
        } else {
            report.failed_ports = list
                .into_iter()
                .map(|(protocol, port, _)| format!("{protocol} {port}"))
                .collect();
            report.note = "未发现支持 UPnP 的路由器（可能路由器未开启 UPnP 或处于多层光猫路由下），请在路由器手动添加以下端口转发".into();
        }
        this
    }

    pub async fn refresh_ip(&mut self) {
        if let Some(router) = &self.gateway
            && let Some(ip) = router_ip(router).await
        {
            self.report.is_cgnat_suspected = !is_valid_public_ipv4(&ip);
            self.report.router_wan_ip = ip;
        }
    }

    pub async fn clear(self) {
        if let Some(router) = &self.gateway {
            join_all(self.ports.into_iter().map(|(protocol, port)| {
                timeout(
                    Duration::from_millis(1500),
                    router.remove_port(protocol, port),
                )
            }))
            .await;
        }
    }
}

async fn router_ip(router: &Igd) -> Option<String> {
    let IpAddr::V4(ip) = timeout(Duration::from_millis(2500), router.get_external_ip())
        .await
        .ok()?
        .ok()?
    else {
        return None;
    };
    Some(ip.to_string())
}

async fn discover(lan: Ipv4Addr) -> Option<Igd> {
    let mut options = SearchOptions::default();
    options.bind_addr = (lan, 0).into();
    options.gateway_ip_version = igd_next::GatewayIpVersion::V4;
    options.timeout = Some(Duration::from_millis(2500));
    options.single_search_timeout = options.timeout;
    if let Ok(router) = search_gateway(options).await {
        return Some(router);
    }

    let gateway = windows_gateway(lan).await?;
    let mut options = SearchOptions::default();
    options.bind_addr = (lan, 0).into();
    options.broadcast_address = (gateway, 1900).into();
    options.gateway_ip_version = igd_next::GatewayIpVersion::V4;
    options.timeout = Some(Duration::from_millis(2500));
    options.single_search_timeout = options.timeout;
    search_gateway(options)
        .await
        .ok()
        .filter(|router| router.addr.ip() == IpAddr::V4(gateway))
}

async fn windows_gateway(lan: Ipv4Addr) -> Option<Ipv4Addr> {
    let out = timeout(
        Duration::from_millis(2500),
        Command::new("route.exe")
            .args(["print", "-4"])
            .creation_flags(0x08000000)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            if cols.next()? != "0.0.0.0" || cols.next()? != "0.0.0.0" {
                return None;
            }
            let gateway = cols.next()?.parse::<Ipv4Addr>().ok()?;
            if cols.next()?.parse::<Ipv4Addr>().ok()? != lan {
                return None;
            }
            Some((cols.next()?.parse::<u32>().ok()?, gateway))
        })
        .min_by_key(|(metric, _)| *metric)
        .map(|(_, gateway)| gateway)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, http::HeaderMap, routing::post};
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    #[tokio::test]
    async fn maps_and_deletes_the_five_hosting_ports() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let capture = seen.clone();
        let router = Router::new().route(
            "/control",
            post(move |header: HeaderMap, body: String| {
                let capture = capture.clone();
                async move {
                    let action = header["soapaction"]
                        .to_str()
                        .unwrap()
                        .trim_matches('"')
                        .split_once('#')
                        .unwrap()
                        .1;
                    capture.lock().unwrap().push((action.to_owned(), body));
                    format!(
                        r#"<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
                    <u:{action}Response xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">
                    </u:{action}Response></s:Body></s:Envelope>"#
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let params = |params: &[&str]| params.iter().map(|s| (*s).into()).collect();
        let gateway = Gateway {
            addr,
            root_url: "/root.xml".into(),
            control_url: "/control".into(),
            control_schema_url: "/scpd.xml".into(),
            provider: Tokio,
            service_type: "urn:schemas-upnp-org:service:WANIPConnection:1".into(),
            control_schema: HashMap::from([
                (
                    "AddPortMapping".into(),
                    params(&[
                        "NewRemoteHost",
                        "NewExternalPort",
                        "NewProtocol",
                        "NewInternalPort",
                        "NewInternalClient",
                        "NewEnabled",
                        "NewPortMappingDescription",
                        "NewLeaseDuration",
                    ]),
                ),
                (
                    "DeletePortMapping".into(),
                    params(&["NewRemoteHost", "NewExternalPort", "NewProtocol"]),
                ),
            ]),
        };
        let mappings = Mappings::map(Some(gateway), Ipv4Addr::new(192, 168, 1, 5), 3001).await;
        assert_eq!(
            mappings.report.mapped_ports,
            ["TCP 3001", "TCP 7880", "TCP 7881", "UDP 7882", "UDP 3478"]
        );
        assert!(mappings.report.failed_ports.is_empty());
        mappings.clear().await;
        let received = seen.lock().unwrap();
        for (protocol, port) in [
            ("TCP", 3001),
            ("TCP", 7880),
            ("TCP", 7881),
            ("UDP", 7882),
            ("UDP", 3478),
        ] {
            for action in ["AddPortMapping", "DeletePortMapping"] {
                assert!(
                    received.iter().any(|(method, body)| method == action
                        && body.contains(&format!("<NewExternalPort>{port}</NewExternalPort>"))
                        && body.contains(&format!("<NewProtocol>{protocol}</NewProtocol>"))),
                    "{action} {protocol} {port}"
                );
            }
        }
        task.abort();
    }
}
