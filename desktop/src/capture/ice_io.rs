use super::turn_relay::{self, IceServer};
use anyhow::{Result, ensure};
use futures_util::{StreamExt, stream::FuturesUnordered};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use str0m::{
    Candidate, Rtc,
    net::{Protocol, TcpType, Transmit},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpSocket, UdpSocket},
    sync::mpsc,
    task::JoinSet,
};

pub struct Packet {
    pub protocol: Protocol,
    pub peer: SocketAddr,
    pub local: SocketAddr,
    pub data: Vec<u8>,
}

pub struct IceIo {
    udp: HashMap<SocketAddr, Arc<UdpSocket>>,
    relays: HashMap<SocketAddr, mpsc::Sender<(SocketAddr, Vec<u8>)>>,
    tcp: HashMap<(SocketAddr, SocketAddr), mpsc::Sender<Vec<u8>>>,
    received: mpsc::Sender<Packet>,
    pub incoming: mpsc::Receiver<Packet>,
    tasks: JoinSet<()>,
}

impl IceIo {
    pub async fn open(
        route: &str,
        servers: &[IceServer],
        relay_only: bool,
        rtc: &mut Rtc,
    ) -> Result<Self> {
        let (received, incoming) = mpsc::channel(256);
        let mut io = Self {
            udp: HashMap::new(),
            relays: HashMap::new(),
            tcp: HashMap::new(),
            received,
            incoming,
            tasks: JoinSet::new(),
        };
        let mut ips: Vec<IpAddr> = crate::sys::config::lan_ips()
            .into_iter()
            .map(IpAddr::V4)
            .collect();
        for peer in tokio::net::lookup_host(route).await? {
            let any = if peer.is_ipv4() {
                "0.0.0.0:0"
            } else {
                "[::]:0"
            };
            if let Ok(probe) = UdpSocket::bind(any).await
                && probe.connect(peer).await.is_ok()
            {
                let ip = probe.local_addr()?.ip();
                if !ips.contains(&ip) {
                    ips.push(ip);
                }
            }
        }
        for ip in ips {
            if relay_only {
                break;
            }
            let Ok(socket) = UdpSocket::bind(SocketAddr::new(ip, 0)).await else {
                continue;
            };
            let local = socket.local_addr()?;
            let socket = Arc::new(socket);
            rtc.add_local_candidate(Candidate::host(local, "udp")?);
            // RFC 6544 active candidates advertise port 9. The connection uses
            // an ephemeral source port selected by Windows.
            rtc.add_local_candidate(
                Candidate::builder()
                    .tcp()
                    .host(SocketAddr::new(ip, 9))
                    .tcptype(TcpType::Active)
                    .build()?,
            );
            io.udp.insert(local, socket.clone());
            let tx = io.received.clone();
            io.tasks.spawn(async move {
                let mut buf = vec![0; 65536];
                while let Ok((n, peer)) = socket.recv_from(&mut buf).await {
                    if tx
                        .send(Packet {
                            protocol: Protocol::Udp,
                            local,
                            peer,
                            data: buf[..n].to_vec(),
                        })
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            });
        }
        let mut allocations = FuturesUnordered::new();
        for server in servers {
            for url in &server.urls {
                if allocations.len() < 8 && (url.starts_with("turn:") || url.starts_with("turns:"))
                {
                    allocations.push(turn_relay::allocate(url, server));
                }
            }
        }
        let deadline =
            tokio::time::Instant::now() + Duration::from_secs(if relay_only { 6 } else { 3 });
        while let Ok(Some(allocation)) = tokio::time::timeout_at(deadline, allocations.next()).await
        {
            let Ok((relay, base)) = allocation else {
                continue;
            };
            let local = relay.local_addr()?;
            if rtc
                .add_local_candidate(Candidate::relayed(local, base, "udp")?)
                .is_none()
            {
                continue;
            }
            let (send, mut outgoing) = mpsc::channel::<(SocketAddr, Vec<u8>)>(128);
            io.relays.insert(local, send);
            let tx = io.received.clone();
            io.tasks.spawn(async move {
                let receive = async {
                    let mut buf = vec![0; 65536];
                    while let Ok((n, peer)) = relay.recv_from(&mut buf).await {
                        if tx
                            .send(Packet {
                                protocol: Protocol::Udp,
                                local,
                                peer,
                                data: buf[..n].to_vec(),
                            })
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                };
                let transmit = async {
                    while let Some((peer, data)) = outgoing.recv().await {
                        let _ = relay.send_to(&data, peer).await;
                    }
                };
                tokio::select! { _ = receive => (), _ = transmit => () }
                let _ = relay.close().await;
            });
        }
        ensure!(
            !io.udp.is_empty() || !io.relays.is_empty(),
            "No usable ICE candidate"
        );
        Ok(io)
    }

    pub async fn transmit(&mut self, t: Transmit) -> Result<()> {
        match t.proto {
            Protocol::Udp => {
                if let Some(relay) = self.relays.get(&t.source) {
                    let _ = relay.try_send((t.destination, t.contents.to_vec()));
                } else if let Some(socket) = self.udp.get(&t.source) {
                    // An unreachable interface is an individual failed ICE check.
                    // ICE can still nominate a different candidate pair.
                    let _ = socket.send_to(&t.contents, t.destination).await;
                }
            }
            Protocol::Tcp => {
                let local = t.source;
                let peer = t.destination;
                if self.tcp.get(&(local, peer)).is_some_and(mpsc::Sender::is_closed) {
                    self.tcp.remove(&(local, peer));
                }
                let tx = self.tcp.entry((local, peer)).or_insert_with(|| {
                    let (tx, rx) = mpsc::channel(128);
                    let incoming = self.received.clone();
                    self.tasks.spawn(async move {
                        let _ = tcp_connection(local, peer, rx, incoming).await;
                    });
                    tx
                });
                let _ = tx.try_send(t.contents.to_vec());
            }
            _ => (),
        }
        Ok(())
    }
}

async fn tcp_connection(
    local: SocketAddr,
    peer: SocketAddr,
    mut outgoing: mpsc::Receiver<Vec<u8>>,
    incoming: mpsc::Sender<Packet>,
) -> Result<()> {
    let socket = if local.is_ipv4() {
        TcpSocket::new_v4()?
    } else {
        TcpSocket::new_v6()?
    };
    socket.bind(SocketAddr::new(local.ip(), 0))?;
    let stream = tokio::time::timeout(Duration::from_secs(5), socket.connect(peer)).await??;
    stream.set_nodelay(true)?;
    let (mut reader, mut writer) = stream.into_split();
    let read = async {
        loop {
            let size = reader.read_u16().await?;
            if size == 0 {
                continue;
            }
            let mut data = vec![0; usize::from(size)];
            reader.read_exact(&mut data).await?;
            incoming
                .send(Packet {
                    protocol: Protocol::Tcp,
                    peer,
                    local,
                    data,
                })
                .await?;
        }
    };
    let write = async {
        while let Some(data) = outgoing.recv().await {
            writer.write_u16(u16::try_from(data.len())?).await?;
            writer.write_all(&data).await?;
        }
        Ok(())
    };
    tokio::select! { r = read => r, r = write => r }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn respawns_tcp_sender_after_closed_connection() -> Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let peer = listener.local_addr()?;
        let local: SocketAddr = "127.0.0.1:0".parse()?;
        let (received, incoming) = mpsc::channel(8);
        let mut io = IceIo {
            udp: HashMap::new(),
            relays: HashMap::new(),
            tcp: HashMap::new(),
            received,
            incoming,
            tasks: JoinSet::new(),
        };
        let (dead_tx, dead_rx) = mpsc::channel(1);
        drop(dead_rx);
        io.tcp.insert((local, peer), dead_tx);

        io.transmit(Transmit {
            proto: Protocol::Tcp,
            source: local,
            destination: peer,
            contents: b"hello".to_vec().into(),
        })
        .await?;

        let (mut stream, _) = tokio::time::timeout(Duration::from_secs(3), listener.accept()).await??;
        let len = tokio::time::timeout(Duration::from_secs(3), stream.read_u16()).await??;
        let mut buf = vec![0u8; usize::from(len)];
        stream.read_exact(&mut buf).await?;
        assert_eq!(&buf, b"hello");
        Ok(())
    }
}
