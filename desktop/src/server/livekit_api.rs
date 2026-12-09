use super::types::{Role, Session, now};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;

const ROOM: &str = "syncstage-theater-main";
type Hs256 = Hmac<Sha256>;

pub fn mac(secret: &str, bytes: &[u8]) -> Hs256 {
    let mut mac = Hs256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(bytes);
    mac
}

fn sign(secret: &str, claims: &Value, room_auth: bool) -> String {
    let header = URL_SAFE_NO_PAD.encode(if room_auth {
        r#"{"alg":"HS256","typ":"JWT"}"#
    } else {
        r#"{"alg":"HS256"}"#
    });
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    let data = format!("{header}.{payload}");
    let sig = URL_SAFE_NO_PAD.encode(mac(secret, data.as_bytes()).finalize().into_bytes());
    format!("{data}.{sig}")
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomClaims {
    pub session_id: String,
    pub user_id: String,
    pub role: Role,
    pub exp: u64,
}

pub fn room_token(secret: &str, session: &Session) -> String {
    let iat = now() / 1000;
    sign(
        secret,
        &json!({
            "sessionId":session.session_id,"userId":session.user.user_id,"role":session.user.role,
            "iat":iat,"exp":iat + if session.host() { 12 } else { 6 } * 3600
        }),
        true,
    )
}

pub fn verify(secret: &str, token: &str) -> Result<RoomClaims> {
    let (data, signature) = token.rsplit_once('.').context("Invalid JWT format")?;
    mac(secret, data.as_bytes()).verify_slice(&URL_SAFE_NO_PAD.decode(signature)?)?;
    let (header, payload) = data.split_once('.').context("Invalid JWT format")?;
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header)?)?;
    ensure!(header["alg"] == "HS256", "Invalid JWT algorithm");
    let claims: RoomClaims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload)?)?;
    ensure!(claims.exp > now() / 1000, "JWT expired");
    Ok(claims)
}

#[derive(Clone)]
pub struct LiveKit {
    pub key: String,
    pub secret: String,
    pub internal: String,
    pub client: Client,
}

impl LiveKit {
    fn token(&self, video: Value, participant: Option<(&str, &str)>, ttl: u64) -> String {
        let nbf = now() / 1000;
        let mut claims = json!({"iss":self.key,"nbf":nbf,"exp":nbf + ttl,"video":video});
        if let Some((identity, name)) = participant {
            claims["sub"] = json!(identity);
            claims["name"] = json!(name);
        }
        sign(&self.secret, &claims, false)
    }

    pub fn participant_token(&self, session: &Session) -> String {
        let mut video = permission(session.user.can_screen_share, false);
        video["roomJoin"] = json!(true);
        video["room"] = json!(ROOM);
        self.token(
            video,
            Some((&session.user.user_id, &session.user.nickname)),
            8 * 3600,
        )
    }

    async fn twirp(&self, method: &str, payload: Value) {
        let token = self.token(json!({"room":ROOM,"roomAdmin":true}), None, 600);
        let _ = self
            .client
            .post(format!(
                "{}/twirp/livekit.RoomService/{method}",
                self.internal
            ))
            .bearer_auth(token)
            .json(&payload)
            .timeout(std::time::Duration::from_secs(3))
            .send()
            .await;
    }

    pub async fn update(&self, identity: &str, can_share: bool) {
        self.twirp(
            "UpdateParticipant",
            json!({
                "room": ROOM, "identity": identity, "permission": permission(can_share, true)
            }),
        )
        .await;
    }

    pub async fn remove(&self, identity: &str) {
        self.twirp(
            "RemoveParticipant",
            json!({"room":ROOM,"identity":identity}),
        )
        .await;
    }
}

fn permission(can_share: bool, twirp: bool) -> Value {
    let sources = if twirp {
        ["MICROPHONE", "SCREEN_SHARE", "SCREEN_SHARE_AUDIO"]
    } else {
        ["microphone", "screen_share", "screen_share_audio"]
    };
    let sources = &sources[..if can_share { 3 } else { 1 }];
    json!({"canPublish":true,"canPublishSources":sources,"canSubscribe":true,"canPublishData":true})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::room_store::RoomStore;

    #[test]
    fn validates_hs256_signature_and_expiration() {
        let session = RoomStore::new("home_hybrid", false, 30., 60).create(
            "Host".into(),
            Role::Host,
            true,
            true,
            &Value::Null,
        );
        let token = room_token("signing-key", &session);
        assert_eq!(
            verify("signing-key", &token).unwrap().session_id,
            session.session_id
        );
        assert!(verify("wrong-key", &token).is_err());
        let expired = sign(
            "signing-key",
            &json!({"sessionId":"s","userId":"u","role":"host","exp":1}),
            true,
        );
        assert!(verify("signing-key", &expired).is_err());
    }

    #[test]
    fn livekit_grant_and_ttl_match_sdk() {
        let lk = LiveKit {
            key: "key".into(),
            secret: "secret".into(),
            internal: String::new(),
            client: Client::new(),
        };
        let mut store = RoomStore::new("home_hybrid", false, 30., 60);
        for (can_share, sources) in [
            (false, json!(["microphone"])),
            (
                true,
                json!(["microphone", "screen_share", "screen_share_audio"]),
            ),
        ] {
            let user = store.create(
                "Viewer".into(),
                Role::Viewer,
                can_share,
                false,
                &Value::Null,
            );
            let jwt = lk.participant_token(&user);
            let claims: Value = serde_json::from_slice(
                &URL_SAFE_NO_PAD
                    .decode(jwt.split('.').nth(1).unwrap())
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(claims["iss"], lk.key);
            assert_eq!(claims["sub"], user.user.user_id);
            assert_eq!(
                claims["video"],
                json!({"room":ROOM,"roomJoin":true,"canPublish":true,
                "canSubscribe":true,"canPublishData":true,"canPublishSources":sources})
            );
            assert_eq!(
                claims["exp"].as_u64().unwrap() - claims["nbf"].as_u64().unwrap(),
                28800
            );
        }
    }
}
