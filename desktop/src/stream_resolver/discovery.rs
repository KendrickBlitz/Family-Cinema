//! Desktop-only public discovery. No room server, saved login or caller-supplied URL.
use super::{list, native::bytes, string};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

async fn request(req: RequestBuilder) -> Result<Value> {
    let res = req
        .header("Accept-Encoding", "gzip")
        .timeout(Duration::from_secs(12))
        .send()
        .await?;
    ensure!(res.status().is_success(), "服务返回 HTTP {}", res.status());
    Ok(serde_json::from_slice(&bytes(res).await?).context("平台未返回有效数据")?)
}

struct WikiCache {
    last_parse: Option<Instant>,
    last: Option<Instant>,
    entries: Vec<(String, Instant, Value)>,
}
static WIKI: Mutex<WikiCache> = Mutex::const_new(WikiCache {
    last_parse: None,
    last: None,
    entries: vec![],
});

async fn wiki(client: &Client, title: &str) -> Result<Value> {
    ensure!(
        title.len() <= 240
            && !title.contains(['|', '#', '?', ':'])
            && !title.chars().any(char::is_control),
        "无效赛事名"
    );
    let mut cache = WIKI.lock().await;
    cache
        .entries
        .retain(|(k, time, _)| time.elapsed().as_secs() < if k.is_empty() { 90 } else { 900 });
    if let Some((_, _, data)) = cache.entries.iter().find(|(k, _, _)| k == title) {
        return Ok(data.clone());
    }
    if title.is_empty() {
        ensure!(
            !cache.last_parse.is_some_and(|t| t.elapsed().as_secs() < 30),
            "请稍后重试"
        );
        cache.last_parse = Some(Instant::now());
    }
    if let Some(t) = cache.last {
        tokio::time::sleep(Duration::from_millis(2100).saturating_sub(t.elapsed())).await;
    }
    let base = client
        .get("https://liquipedia.net/counterstrike/api.php")
        .header(
            "User-Agent",
            "SyncStage3D/5 (https://github.com/KendrickBlitz/Family-Cinema)",
        )
        .query(&[("format", "json"), ("formatversion", "2")]);
    let req = if title.is_empty() {
        base.query(&[
            ("action", "parse"),
            ("page", "Liquipedia:Matches"),
            ("prop", "text"),
        ])
    } else {
        let mut titles = title.to_owned();
        if let Some((parent, _)) = title.rsplit_once('/') {
            if parent.contains('/') {
                titles.push('|');
                titles.push_str(parent);
            }
        }
        base.query(&[
            ("action", "query"),
            ("prop", "extlinks"),
            ("ellimit", "max"),
            ("redirects", "1"),
            ("titles", titles.as_str()),
        ])
    };
    cache.last = Some(Instant::now());
    let res = request(req).await?;
    let data = if title.is_empty() {
        Value::String(
            res["parse"]["text"]
                .as_str()
                .context("赛程暂不可用")?
                .to_owned(),
        )
    } else {
        let pages = res["query"]["pages"]
            .as_array()
            .context("赛事频道暂不可用")?;
        let mut sorted: Vec<_> = pages.iter().collect();
        sorted.sort_by_key(|p| string(&p["title"]).replace(' ', "_") != title.replace(' ', "_"));
        Value::Array(
            sorted
                .into_iter()
                .flat_map(|p| list(&p["extlinks"]))
                .filter_map(|l| l["url"].as_str())
                .filter(|s| s.len() < 512)
                .take(1000)
                .map(Value::from)
                .collect(),
        )
    };
    if cache.entries.len() >= 32 {
        cache.entries.remove(0);
    }
    cache
        .entries
        .push((title.to_owned(), Instant::now(), data.clone()));
    Ok(data)
}

fn label(field: &Value) -> String {
    let raw = field.as_str().unwrap_or_default();
    raw.replace("<em class=\"keyword\">", "")
        .replace("</em>", "")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .chars()
        .take(180)
        .collect()
}
fn add(rows: &mut Vec<Value>, id: &Value, name: &Value, title: &Value, live: bool) {
    let id = if let Some(n) = id.as_u64() {
        n.to_string()
    } else {
        string(id).to_owned()
    };
    if rows.len() >= 24
        || id.is_empty()
        || id == "0"
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return;
    }
    if let Some(row) = rows.iter_mut().find(|r| r["id"] == id) {
        if live {
            row["live"] = json!(true);
        }
        return;
    }
    rows.push(json!({"id":id,"name":label(name),"title":label(title),"live":live}));
}
fn yes(v: &Value) -> bool {
    v == 1 || v == "1" || v == true
}

fn videos(node: &Value, rows: &mut Vec<Value>) {
    if rows.len() >= 24 {
        return;
    }
    if let Some(v) = node.get("videoRenderer") {
        let live = list(&v["badges"])
            .iter()
            .any(|b| b["metadataBadgeRenderer"]["style"] == "BADGE_STYLE_TYPE_LIVE_NOW")
            || list(&v["thumbnailOverlays"])
                .iter()
                .any(|b| b["thumbnailOverlayTimeStatusRenderer"]["style"] == "LIVE");
        if live && string(&v["videoId"]).len() == 11 {
            add(
                rows,
                &v["videoId"],
                &v["ownerText"]["runs"][0]["text"],
                &v["title"]["runs"][0]["text"],
                true,
            );
        }
    } else if let Some(obj) = node.as_object() {
        for child in obj.values() {
            videos(child, rows);
        }
    } else {
        for child in list(node) {
            videos(child, rows);
        }
    }
}

fn parse(source: &str, v: &Value) -> Result<Vec<Value>> {
    let mut rows = vec![];
    match source {
        "douyu" => {
            ensure!(v["data"].is_object(), "斗鱼搜索暂不可用");
            for r in list(&v["data"]["relateShow"]).iter().chain(
                list(&v["data"]["relateUser"])
                    .iter()
                    .map(|a| &a["anchorInfo"]),
            ) {
                add(
                    &mut rows,
                    &r["rid"],
                    &r["nickName"],
                    &r["roomName"],
                    yes(&r["isLive"]),
                );
            }
        }
        "huya" => {
            ensure!(v["response"].is_object(), "虎牙搜索暂不可用");
            for group in ["3", "1"] {
                for r in list(&v["response"][group]["docs"]) {
                    add(
                        &mut rows,
                        &r["room_id"],
                        &r["game_nick"],
                        r.get("game_introduction")
                            .filter(|value| !string(value).is_empty())
                            .unwrap_or(&r["game_roomName"]),
                        group == "3" || yes(&r["gameLiveOn"]),
                    );
                }
            }
        }
        "bilibili" => {
            ensure!(v["code"] == 0, "B 站搜索暂不可用，请稍后再试");
            for r in list(&v["data"]["result"]) {
                add(
                    &mut rows,
                    &r["roomid"],
                    &r["uname"],
                    &r["title"],
                    yes(&r["live_status"]),
                );
            }
        }
        "twitch" => {
            let edges = v["data"]["searchFor"]["channels"]["edges"]
                .as_array()
                .context("Twitch 搜索暂不可用")?;
            for edge in edges {
                let u = &edge["item"];
                add(
                    &mut rows,
                    &u["login"],
                    &u["displayName"],
                    &u["broadcastSettings"]["title"],
                    u["stream"].is_object(),
                );
            }
        }
        "youtube" => {
            ensure!(v["contents"].is_object(), "YouTube 搜索暂不可用");
            videos(&v["contents"], &mut rows);
        }
        _ => bail!("不支持的平台"),
    }
    Ok(rows)
}

pub(crate) async fn discover(client: &Client, source: &str, q: &str) -> Result<Value> {
    if source == "schedule" {
        return wiki(client, "").await;
    }
    if source == "channels" && !q.is_empty() {
        return wiki(client, q).await;
    }
    ensure!(
        !q.is_empty() && q.chars().count() <= 60,
        "请输入 1 至 60 字"
    );
    let get = |url: &str, referer: &str| client.get(url).header("Referer", referer);
    const CHANNELS: &str = r#"query SearchFor($q: String!, $platform: String!) {
        searchFor(userQuery: $q, platform: $platform) {
            channels { edges { item { ... on User {
                id login displayName broadcastSettings { title } stream { id title }
            } } } }
        }
    }"#;
    let req = match source {
        "douyu"=>get("https://www.douyu.com/japi/search/api/searchShow?page=1&pageSize=20","https://www.douyu.com/search/").query(&[("kw",q)]),
        "huya"=>get("https://search.cdn.huya.com/?m=Search&do=getSearchContent&uid=0&v=4&typ=-5&livestate=0&rows=20&start=0","https://www.huya.com/").query(&[("q",q)]),
        "bilibili"=>get("https://api.bilibili.com/x/web-interface/wbi/search/type?search_type=live_room","https://search.bilibili.com/").query(&[("keyword",q)]),
        "twitch"=>client.post("https://gql.twitch.tv/gql").header("Client-ID","kimne78kx3ncx6brgo4mv6wki5h1ko")
            .json(&json!({"query": CHANNELS, "variables":{"q":q,"platform":"web"}})),
        "youtube"=>client.post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
            .header("Origin","https://www.youtube.com").header("Referer","https://www.youtube.com/")
            .json(&json!({"context":{"client":{"clientName":"WEB","clientVersion":"2.20261201.00.00","hl":"zh-CN"}},"query":q,"params":"EgJAAQ=="})),
        _=>bail!("不支持的平台")
    };
    let mut result = parse(source, &request(req).await?)?;
    if source == "douyu" && result.is_empty() {
        let users = get(
            "https://www.douyu.com/japi/search/api/searchUser?page=1&pageSize=20&filterType=1",
            "https://www.douyu.com/search/",
        )
        .query(&[("kw", q)]);
        result = parse(source, &request(users).await?)?;
    }
    result.sort_by_key(|v| v["live"] != true);
    Ok(Value::Array(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes_public_rooms() {
        let rows=parse("huya",&json!({"response":{"3":{"docs":[{"room_id":6657,"game_nick":"bob","game_introduction":"","game_roomName":"fallback"},{"room_id":"../abc"}]},"1":{"docs":[{"room_id":"6657"}]}}})).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "6657");
        assert_eq!(rows[0]["title"], "fallback");
        assert!(parse("bilibili", &json!({"code":-412})).is_err());
        assert_eq!(label(&json!("<em class=\"keyword\">CS</em>2")), "CS2");
    }
    #[tokio::test]
    #[ignore = "public endpoints"]
    async fn online() {
        let c = Client::builder()
            .user_agent(crate::relay::USER_AGENT_VALUE)
            .build()
            .unwrap();
        let check = |s: &'static str| {
            let c = c.clone();
            async move {
                let r = discover(&c, s, if s == "twitch" { "pgl" } else { "CS2" }).await;
                match r {
                    Ok(v) => println!("{s}: {} {}", list(&v).len(), v[0]),
                    Err(e) => println!("{s}: {e:#}"),
                }
            }
        };
        tokio::join!(
            check("douyu"),
            check("bilibili"),
            check("huya"),
            check("twitch"),
            check("youtube")
        );
    }
}
