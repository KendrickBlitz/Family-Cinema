use super::*;
use std::net::Ipv4Addr;
use futures_util::SinkExt;
use tokio_tungstenite::{connect_async, tungstenite::Message};

#[test]
fn proxy_scopes_and_trusted_hop() {
    let mut headers = HeaderMap::new();
    headers.insert("x-forwarded-for", "10.0.0.1, 203.0.113.7".parse().unwrap());
    let peer: SocketAddr = "192.168.3.1:8080".parse().unwrap();
    assert_eq!(client_ip(&headers, Some(peer), &[]), "");
    assert_eq!(client_ip(&HeaderMap::new(), Some(peer), &[]), "192.168.3.1");
    assert_eq!(client_ip(&headers, Some(peer), &[peer.ip()]), "203.0.113.7");
    assert_eq!(client_ip(&headers, None, &[]), "");
    for (host, expected) in [
        ("example.org", [true,true,true]),
        ("10.0.0.5", [false,true,true]),
        ("100.64.0.5", [false,true,true]),
        ("[fd00::5]", [false,true,true]),
        ("[::ffff:127.0.0.1]", [false,false,true]),
        ("[fe80::1]", [false,false,false]),
        ("169.254.10.1", [false,false,false]),
        ("10.0.0.5:7880", [false,false,false]),
        ("localhost:7880", [false,false,false]),
    ] {
        let url = Url::parse(&format!("https://{host}/video")).unwrap();
        assert_eq!([ProxyDns::Public, ProxyDns::Lan, ProxyDns::Local].map(|p| p.permits(&url)), expected);
    }
}

// Exercise the actual room snapshot under both configurations without starting
// the desktop port mapper, an external listener or a LiveKit process.
#[tokio::test]
async fn room_mode_over_loopback() -> Result<()> {
    for public_mode in [false, true] {
        let temp = tempfile::tempdir()?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?;
        let client = Client::builder().no_proxy().build()?;
        let secret = || uuid::Uuid::new_v4().simple().to_string();
        let password = secret();
        let settings = Settings {
            port: address.port(),
            public_mode,
            deploy_mode: "home".into(),
            host_password: password.clone(),
            jwt_secret: secret(),
            movies: temp.path().join("movies"),
            data: temp.path().join("data"),
            dist: temp.path().join("dist"),
            assets: None,
            livekit: LiveKit {
                key: secret(),
                secret: secret(),
                internal: "http://127.0.0.1:0".into(),
                client: client.clone(),
            },
        };
        let server = start(listener, settings, client.clone()).await?;
        let host_url = format!("http://{address}/api/auth/host");
        let old = client.post(&host_url).header("X-SyncStage-Version", "5.2.0")
            .json(&json!({"nickname":"local","hostPassword":password})).send().await?;
        assert_eq!(old.status().as_u16(), 426);
        let reason: Value = old.json().await?;
        assert_eq!(reason["reason"], "update");
        assert_eq!(reason["minSupportedVersion"], crate::updater::minimum_client());
        let health: Value = client.get(format!("http://{address}/api/health")).send().await?.json().await?;
        assert_eq!(health["minSupportedVersion"], reason["minSupportedVersion"]);
        let response: Value = client
            .post(&host_url)
            .header("X-SyncStage-Version", env!("CARGO_PKG_VERSION"))
            .json(&json!({"nickname":"local","hostPassword":password}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let url = format!("ws://{address}/socket.io/?EIO=4&transport=websocket");
        let (mut ws, _) = connect_async(url).await?;
        let snapshot = timeout(Duration::from_secs(5), async {
            while let Some(msg) = ws.next().await {
                let Message::Text(data) = msg? else { continue };
                if data.starts_with('0') {
                    let auth = json!({"token":response["token"],"clientVersion":env!("CARGO_PKG_VERSION")});
                    ws.send(Message::Text(format!("40{auth}").into())).await?;
                } else if let Some(event) = data.strip_prefix("42") {
                    let values: Value = serde_json::from_str(event)?;
                    if values[0] == "room:state" {
                        return Ok::<_, anyhow::Error>(values[1].clone());
                    }
                }
            }
            bail!("socket closed before state");
        })
        .await??;
        assert_eq!(snapshot["deployMode"], "home");
        assert_eq!(snapshot["publicMode"], public_mode);
        assert_eq!(snapshot["members"][0]["isLan"], true);
        println!("loopback room:state publicMode={public_mode}, isLan=true");
        ws.close(None).await?;
        server.stop().await;
    }
    Ok(())
}
