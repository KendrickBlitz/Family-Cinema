use axum::serve::Listener;
use futures_util::{StreamExt, future::BoxFuture, stream::FuturesUnordered};
use std::{io, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;

pub(crate) const PORT: u16 = 3478;
pub(crate) const SIGNAL_DOMAIN: &str = "syncstage.invalid";
const MAX_PROBES: usize = 128;
type Accepted = (TcpStream, SocketAddr);

pub(super) struct RoomListener {
    listener: TcpListener,
    public: bool,
    pending: FuturesUnordered<BoxFuture<'static, Option<Accepted>>>,
    relay_slots: Arc<Semaphore>,
    stop: CancellationToken,
}

impl RoomListener {
    pub(super) fn new(listener: TcpListener, public: bool, stop: CancellationToken) -> Self {
        let public = public && listener.local_addr().is_ok_and(|addr| addr.port() != PORT);
        Self {
            listener,
            public,
            pending: FuturesUnordered::new(),
            relay_slots: Arc::new(Semaphore::new(256)),
            stop,
        }
    }
}

impl Listener for RoomListener {
    type Io = TcpStream;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> Accepted {
        if !self.public {
            return Listener::accept(&mut self.listener).await;
        }
        loop {
            tokio::select! {
                conn = Listener::accept(&mut self.listener), if self.pending.len() < MAX_PROBES => {
                    self.pending.push(Box::pin(route(conn, self.relay_slots.clone(), self.stop.clone())));
                }
                Some(result) = self.pending.next(), if !self.pending.is_empty() => {
                    if let Some(http) = result { return http; }
                }
            }
        }
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.listener.local_addr()
    }
}

async fn route(
    (mut socket, addr): Accepted,
    slots: Arc<Semaphore>,
    stop: CancellationToken,
) -> Option<Accepted> {
    if !timeout(Duration::from_secs(3), is_turn(&socket))
        .await
        .ok()?
        .ok()?
    {
        return Some((socket, addr));
    }

    let media = SocketAddr::from(([127, 0, 0, 1], PORT));
    let permit = slots.try_acquire_owned().ok()?;
    tokio::spawn(async move {
        let forward = async {
            let _permit = permit;
            if let Ok(Ok(mut upstream)) =
                timeout(Duration::from_secs(2), TcpStream::connect(media)).await
            {
                let _ = socket.set_nodelay(true);
                let _ = upstream.set_nodelay(true);
                let _ = tokio::io::copy_bidirectional(&mut socket, &mut upstream).await;
            }
        };
        tokio::select! {
            _ = stop.cancelled() => {},
            _ = forward => {},
        }
    });
    None
}

// A new TURN/TCP stream starts with a STUN Allocate request. Peek so both
// the HTTP parser and LiveKit receive their original bytes.
async fn is_turn(socket: &TcpStream) -> io::Result<bool> {
    let mut prefix = [0; 8];
    loop {
        let count = socket.peek(&mut prefix).await?;
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if prefix[0].is_ascii_graphic() {
            return Ok(false);
        }
        if count == prefix.len() {
            let payload = u16::from_be_bytes([prefix[2], prefix[3]]);
            if prefix[..2] == [0, 3] && prefix[4..8] == [0x21, 0x12, 0xa4, 0x42] && payload % 4 == 0
            {
                return Ok(true);
            }
            return Err(io::ErrorKind::InvalidData.into());
        }
        sleep(Duration::from_millis(8)).await;
    }
}
