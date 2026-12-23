use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use serde::Deserialize;
use std::{io, net::SocketAddr, sync::Arc};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, UdpSocket},
    sync::Mutex,
};
use turn::client::{Client, ClientConfig};
use webrtc_util::Conn;

#[derive(Clone, Deserialize)]
pub struct IceServer {
    #[allow(dead_code)]
    pub urls: Vec<String>,
    pub username: String,
    pub credential: String,
}
pub type Connection = Arc<dyn Conn + Send + Sync>;

// STUN and ChannelData have their own stream framing (RFC 8489 / RFC 8656).
// TURN/TLS uses the Windows trust store through native-tls.
struct TurnStream {
    local: SocketAddr,
    peer: SocketAddr,
    reader: Mutex<Box<dyn AsyncRead + Unpin + Send>>,
    writer: Mutex<Box<dyn AsyncWrite + Unpin + Send>>,
}
impl TurnStream {
    fn new(
        stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
        local: SocketAddr,
        peer: SocketAddr,
    ) -> Self {
        let (r, w) = tokio::io::split(stream);
        Self {
            local,
            peer,
            reader: Mutex::new(Box::new(r)),
            writer: Mutex::new(Box::new(w)),
        }
    }
}
#[async_trait]
impl Conn for TurnStream {
    async fn connect(&self, peer: SocketAddr) -> webrtc_util::Result<()> {
        if peer != self.peer {
            return Err(io::Error::other("TURN peer changed").into());
        }
        Ok(())
    }
    async fn recv(&self, buf: &mut [u8]) -> webrtc_util::Result<usize> {
        let mut r = self.reader.lock().await;
        let mut header = [0; 4];
        r.read_exact(&mut header).await?;
        let payload = u16::from_be_bytes([header[2], header[3]]) as usize;
        let (size, padding) = match header[0] >> 6 {
            0 => (20 + payload, 0),
            1 => (4 + payload, (4 - payload % 4) % 4),
            _ => return Err(io::Error::other("Invalid TURN stream frame").into()),
        };
        if size > buf.len() {
            return Err(io::Error::other("Oversize TURN stream frame").into());
        }
        buf[..4].copy_from_slice(&header);
        r.read_exact(&mut buf[4..size]).await?;
        r.read_exact(&mut [0; 3][..padding]).await?;
        Ok(size)
    }
    async fn recv_from(&self, buf: &mut [u8]) -> webrtc_util::Result<(usize, SocketAddr)> {
        Ok((self.recv(buf).await?, self.peer))
    }
    async fn send(&self, buf: &[u8]) -> webrtc_util::Result<usize> {
        let mut w = self.writer.lock().await;
        w.write_all(buf).await?;
        if buf.first().is_some_and(|byte| byte >> 6 == 1) {
            w.write_all(&[0; 3][..(4 - buf.len() % 4) % 4]).await?;
        }
        Ok(buf.len())
    }
    async fn send_to(&self, buf: &[u8], peer: SocketAddr) -> webrtc_util::Result<usize> {
        self.connect(peer).await?;
        self.send(buf).await
    }
    fn local_addr(&self) -> webrtc_util::Result<SocketAddr> {
        Ok(self.local)
    }
    fn remote_addr(&self) -> Option<SocketAddr> {
        Some(self.peer)
    }
    async fn close(&self) -> webrtc_util::Result<()> {
        self.writer.lock().await.shutdown().await?;
        Ok(())
    }
    fn as_any(&self) -> &(dyn std::any::Any + Send + Sync) {
        self
    }
}

pub async fn allocate(uri: &str, server: &IceServer) -> Result<(Connection, SocketAddr)> {
    let (scheme, authority) = uri.split_once(':').context("Missing TURN scheme")?;
    ensure!(
        matches!(scheme, "turn" | "turns"),
        "Unsupported TURN scheme"
    );
    let uri = reqwest::Url::parse(&format!("{scheme}://{authority}"))?;
    let host = uri
        .host_str()
        .context("Missing TURN host")?
        .trim_matches(['[', ']']);
    let tls = scheme == "turns";
    let port = uri.port().unwrap_or(if tls { 5349 } else { 3478 });
    let tcp = tls
        || uri
            .query_pairs()
            .any(|(k, v)| k == "transport" && v == "tcp");
    let peers: Vec<_> = tokio::net::lookup_host((host, port)).await?.collect();
    for peer in peers {
        let conn: Connection = if tcp {
            let Ok(stream) = TcpStream::connect(peer).await else {
                continue;
            };
            let local = stream.local_addr()?;
            stream.set_nodelay(true)?;
            if tls {
                let tls = tokio_native_tls::TlsConnector::from(
                    tokio_native_tls::native_tls::TlsConnector::new()?,
                );
                Arc::new(TurnStream::new(
                    tls.connect(host, stream).await?,
                    local,
                    peer,
                ))
            } else {
                Arc::new(TurnStream::new(stream, local, peer))
            }
        } else {
            let socket = UdpSocket::bind(if peer.is_ipv4() {
                "0.0.0.0:0"
            } else {
                "[::]:0"
            })
            .await?;
            socket.connect(peer).await?;
            Arc::new(socket)
        };
        let local = conn.local_addr()?;
        let client = Client::new(ClientConfig {
            stun_serv_addr: String::new(),
            turn_serv_addr: peer.to_string(),
            username: server.username.clone(),
            password: server.credential.clone(),
            realm: String::new(),
            software: String::new(),
            rto_in_ms: 0,
            conn,
            vnet: None,
        })
        .await?;
        client.listen().await?;
        let relay = client.allocate().await?;
        return Ok((Arc::new(relay), local));
    }
    anyhow::bail!("No reachable TURN endpoint")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use turn::{
        auth::{AuthHandler, generate_auth_key},
        relay::relay_static::RelayAddressGeneratorStatic,
        server::{
            Server,
            config::{ConnConfig, ServerConfig},
        },
    };
    use webrtc_util::vnet::net::Net;

    struct FixtureAuth;
    impl AuthHandler for FixtureAuth {
        fn auth_handle(
            &self,
            username: &str,
            realm: &str,
            _: SocketAddr,
        ) -> std::result::Result<Vec<u8>, turn::Error> {
            if username != "subscriber" || realm != "fixture" {
                return Err(turn::Error::ErrFakeErr);
            }
            Ok(generate_auth_key(username, realm, "fixture-credential"))
        }
    }
    #[tokio::test]
    async fn authenticated_turn_allocation_relays_both_directions() -> Result<()> {
        let conn = Arc::new(UdpSocket::bind("127.0.0.1:0").await?);
        let addr = conn.local_addr()?;
        let server = Server::new(ServerConfig {
            conn_configs: vec![ConnConfig {
                conn,
                relay_addr_generator: Box::new(RelayAddressGeneratorStatic {
                    relay_address: addr.ip(),
                    address: "127.0.0.1".into(),
                    net: Arc::new(Net::new(None)),
                }),
            }],
            realm: "fixture".into(),
            auth_handler: Arc::new(FixtureAuth),
            channel_bind_timeout: Duration::ZERO,
            alloc_close_notify: None,
        })
        .await?;
        let exchange = async {
            let (relay, _) = allocate(
                &format!("turn:{addr}?transport=udp"),
                &IceServer {
                    urls: vec![],
                    username: "subscriber".into(),
                    credential: "fixture-credential".into(),
                },
            )
            .await?;
            let peer = UdpSocket::bind("127.0.0.1:0").await?;
            relay.send_to(b"request", peer.local_addr()?).await?;
            let mut buf = [0; 32];
            let (n, from) = peer.recv_from(&mut buf).await?;
            assert_eq!(&buf[..n], b"request");
            assert_eq!(from, relay.local_addr()?);
            peer.send_to(b"response", from).await?;
            let (n, from) = relay.recv_from(&mut buf).await?;
            assert_eq!(&buf[..n], b"response");
            assert_eq!(from, peer.local_addr()?);
            relay.close().await?;
            Ok::<_, anyhow::Error>(())
        };
        let result = tokio::time::timeout(Duration::from_secs(8), exchange).await;
        server.close().await?;
        result?
    }
    #[tokio::test]
    async fn tcp_turn_preserves_channel_padding_and_stun_boundaries() -> Result<()> {
        let (a, b) = tokio::io::duplex(256);
        let addr = "127.0.0.1:3478".parse()?;
        let writer = TurnStream::new(a, addr, addr);
        let reader = TurnStream::new(b, addr, addr);
        let channel = [0x40, 1, 0, 3, 1, 2, 3];
        let stun = [0; 20];
        writer.send(&channel).await?;
        writer.send(&stun).await?;
        let mut buf = [0; 64];
        let n = reader.recv(&mut buf).await?;
        assert_eq!(&buf[..n], channel);
        let n = reader.recv(&mut buf).await?;
        assert_eq!(&buf[..n], stun);
        Ok(())
    }
}
