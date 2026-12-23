use super::*;
use futures_util::SinkExt;
use tokio_tungstenite::{connect_async, tungstenite::Message};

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
