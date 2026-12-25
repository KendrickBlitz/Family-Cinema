use super::{detect_proto, list, nonempty, room_segment, string};
use crate::{
    relay::{USER_AGENT_VALUE, http_url},
    sys::cookies::{Platform, now_ms},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::read::MultiGzDecoder;
use md5::{Digest, Md5};
use reqwest::{
    Client, RequestBuilder, Response, Url,
    header::{CONTENT_ENCODING, COOKIE, LOCATION, ORIGIN, REFERER, SET_COOKIE, USER_AGENT},
};
use serde_json::{Value, json};
use std::io::Read;

pub(super) async fn resolve(
    client: &Client,
    platform: Platform,
    original: &Url,
    cookie: &str,
) -> Result<Value> {
    let room = room_segment(original).context("Missing live room ID")?;
    ensure!(
        room.len() <= 100
            && room
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')),
        "Invalid live room ID"
    );
    let referer = format!("{}/{room}", platform.origin());
    match platform.key() {
        "huya" => huya(client, &room, &referer, cookie).await,
        "douyu" => douyu(client, &room, &referer, cookie).await,
        "douyin" => douyin(client, &room, &referer, cookie).await,
        _ => unreachable!(),
    }
}

fn headers(request: RequestBuilder, referer: &str, cookie: &str) -> RequestBuilder {
    let origin = Url::parse(referer).unwrap().origin().ascii_serialization();
    let request = request
        .header(USER_AGENT, USER_AGENT_VALUE)
        .header(REFERER, referer)
        .header(ORIGIN, origin);
    if cookie.is_empty() {
        request
    } else {
        request.header(COOKIE, cookie)
    }
}

pub(super) async fn bytes(mut response: Response) -> Result<Vec<u8>> {
    const MAX_BYTES: usize = 8 * 1024 * 1024;
    response = response.error_for_status()?;
    let gzip = response
        .headers()
        .get(CONTENT_ENCODING)
        .is_some_and(|encoding| encoding.as_bytes().eq_ignore_ascii_case(b"gzip"));
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            body.len() + chunk.len() <= MAX_BYTES,
            "Platform response too large"
        );
        body.extend_from_slice(&chunk);
    }
    if gzip {
        let mut decoded = Vec::new();
        MultiGzDecoder::new(body.as_slice())
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut decoded)
            .context("Invalid gzip response from streaming platform")?;
        ensure!(decoded.len() <= MAX_BYTES, "Platform response too large");
        return Ok(decoded);
    }
    Ok(body)
}

async fn read_json(request: RequestBuilder) -> Result<Value> {
    Ok(serde_json::from_slice(
        &bytes(request.send().await?).await?,
    )?)
}

fn value_prefix(raw: &str) -> Option<Value> {
    serde_json::Deserializer::from_str(raw.trim_start())
        .into_iter::<Value>()
        .next()?
        .ok()
}

fn assignment(html: &str, key: &str) -> Option<Value> {
    html.match_indices(key).find_map(|(offset, _)| {
        if offset > 0 && html.as_bytes()[offset - 1].is_ascii_alphanumeric() {
            return None;
        }
        let tail = html[offset + key.len()..]
            .trim_start_matches('"')
            .trim_start();
        value_prefix(tail.strip_prefix(['=', ':'])?)
    })
}

fn number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

fn md5(input: &str) -> String {
    format!("{:x}", Md5::digest(input.as_bytes()))
}

fn make_result(
    platform: &str,
    room: &str,
    title: &Value,
    author: &Value,
    referer: &str,
    live: bool,
) -> Value {
    json!({"platform":platform,"roomId":room,"title":nonempty(title).unwrap_or(room),"author":author,"referer":referer,"isLive":live,"options":[]})
}

fn add_option(
    result: &mut Value,
    url: &str,
    protocol: &str,
    line: &str,
    quality: &str,
    bitrate: Option<u64>,
) {
    if http_url(url).is_err() {
        return;
    }
    let referer = result["referer"].clone();
    let options = result["options"].as_array_mut().unwrap();
    if options.iter().any(|option| option["url"] == url) {
        return;
    }
    let mut option = json!({"id":format!("live_{}",options.len()),"url":url,"protocol":protocol,"label":format!("{quality} · {line} · {}",protocol.to_uppercase()),
        "qualityLabel":quality,"lineName":line,"referer":referer,"userAgent":USER_AGENT_VALUE});
    if let Some(bitrate) = bitrate.filter(|bitrate| *bitrate != 0) {
        option["tbrKbps"] = json!(bitrate);
    }
    options.push(option);
}

fn playable(result: Value) -> Result<Value> {
    ensure!(
        !list(&result["options"]).is_empty(),
        "No native play URLs returned"
    );
    Ok(result)
}

fn huya_stream(html: &str) -> Option<Value> {
    let config = html
        .split_once("hyPlayerConfig")
        .map_or(html, |(_, tail)| tail);
    let stream = assignment(config, "stream").or_else(|| {
        assignment(html, "hyPlayerConfig").and_then(|value| value.get("stream").cloned())
    })?;
    if let Some(encoded) = stream.as_str() {
        serde_json::from_slice(&STANDARD.decode(encoded).ok()?).ok()
    } else {
        Some(stream)
    }
}

pub(crate) async fn huya_page(client: &Client, referer: &str, cookie: &str) -> Result<String> {
    let mut url = http_url(referer)?;
    for _ in 0..5 {
        let response = headers(client.get(url.clone()), referer, cookie)
            .send()
            .await?;
        if !response.status().is_redirection() {
            return Ok(String::from_utf8_lossy(&bytes(response).await?).into_owned());
        }
        let location = response
            .headers()
            .get(LOCATION)
            .context("Missing Huya redirect")?;
        url = http_url(url.join(location.to_str()?)?.as_str())?;
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        ensure!(
            url.scheme() == "https" && url.port().is_none()
                && (host == "huya.com" || host.ends_with(".huya.com"))
                && url.username().is_empty()
                && url.password().is_none(),
            "Unexpected Huya room redirect"
        );
    }
    anyhow::bail!("Too many Huya room redirects")
}

pub(crate) fn huya_channel(html: &str) -> Option<u64> {
    let room = assignment(html, "TT_ROOM_DATA")
        .or_else(|| assignment(html, "roomInfo"))
        .unwrap_or_default();
    let stream = huya_stream(html).unwrap_or_default();
    let info = &stream["data"][0]["gameLiveInfo"];
    let first = &stream["data"][0]["gameStreamInfoList"][0];
    number(&room["lChannelId"])
        .or_else(|| number(&info["channelId"]))
        .or_else(|| number(&first["lChannelId"]))
        .or_else(|| assignment(html, "lChannelId").as_ref().and_then(number))
        .filter(|&channel| channel > 0)
}

fn huya_url(line: &Value, stem: &str, ratio: u64, now: u64, uid: u32) -> Option<Url> {
    let base = nonempty(&line[format!("s{stem}Url")])?.trim_end_matches('/');
    let anti = string(&line[format!("s{stem}AntiCode")]).replace("&amp;", "&");
    let name = nonempty(&line["sStreamName"])?;
    let suffix = nonempty(&line[format!("s{stem}UrlSuffix")]).unwrap_or(if stem == "Flv" {
        "flv"
    } else {
        "m3u8"
    });
    let url = if base.starts_with("//") {
        format!("https:{base}/{name}.{suffix}")
    } else {
        format!("{base}/{name}.{suffix}")
    };
    let mut url = http_url(&url).ok()?;
    if !anti.is_empty() {
        let mut query = url.clone();
        query.set_query(Some(anti.trim_start_matches('?')));
        let fields: std::collections::HashMap<_, _> = query.query_pairs().collect();
        let encoded = fields
            .get("fm")
            .and_then(|value| STANDARD.decode(value.as_bytes()).ok());
        if let (Some(prefix), Some(ws_time)) = (
            encoded
                .as_deref()
                .and_then(|raw| std::str::from_utf8(raw).ok())
                .and_then(|raw| raw.split('_').next()),
            fields.get("wsTime"),
        ) {
            let converted = uid.rotate_left(8);
            let sequence = now + u64::from(uid);
            let ctype = fields
                .get("ctype")
                .map_or("huya_live", |value| value.as_ref());
            let digest = md5(&format!("{sequence}|{ctype}|100"));
            let secret = md5(&format!("{prefix}_{converted}_{name}_{digest}_{ws_time}"));
            url.query_pairs_mut().extend_pairs([
                ("wsSecret", secret),
                ("wsTime", ws_time.to_string()),
                ("ctype", ctype.to_owned()),
                (
                    "fs",
                    fields
                        .get("fs")
                        .map(ToString::to_string)
                        .unwrap_or_default(),
                ),
                ("seqid", sequence.to_string()),
                ("u", converted.to_string()),
                ("sdk_sid", now.to_string()),
                ("t", "100".into()),
                ("ver", "1".into()),
                ("sv", "2401090219".into()),
                ("codec", "264".into()),
            ]);
        } else {
            url.set_query(Some(anti.trim_start_matches('?')));
        }
    }
    if ratio > 0 {
        url.query_pairs_mut()
            .append_pair("ratio", &ratio.to_string());
    }
    Some(url)
}

async fn huya(client: &Client, room: &str, referer: &str, cookie: &str) -> Result<Value> {
    let html = huya_page(client, referer, cookie).await?;
    let page = assignment(&html, "TT_ROOM_DATA")
        .or_else(|| assignment(&html, "roomInfo"))
        .unwrap_or_default();
    if number(&page["eLiveStatus"]) == Some(0) {
        return Ok(make_result(
            "Huya",
            room,
            &page["sIntroduction"],
            &page["sNick"],
            referer,
            false,
        ));
    }
    let stream = huya_stream(&html).context("Huya stream data not found")?;
    let info = &stream["data"][0]["gameLiveInfo"];
    let room = number(&info["profileRoom"])
        .or_else(|| number(&page["lProfileRoom"]))
        .map_or_else(|| room.to_owned(), |id| id.to_string());
    let mut result = make_result(
        "Huya",
        &room,
        &info["roomName"],
        &info["nick"],
        referer,
        true,
    );
    let qualities = list(&stream["vMultiStreamInfo"]);
    let now = now_ms();
    let uid = 12_340_000 + (now % 10_000) as u32;
    for (index, line) in list(&stream["data"][0]["gameStreamInfoList"])
        .iter()
        .take(12)
        .enumerate()
    {
        let name =
            nonempty(&line["sCdnType"]).map_or_else(|| format!("CDN {}", index + 1), str::to_owned);
        for (stem, protocol) in [("Flv", "flv"), ("Hls", "hls")] {
            let quality = std::iter::once((0, "Source".to_owned())).chain(
                qualities.iter().take(10).filter_map(|entry| {
                    let bitrate = number(&entry["iBitRate"]).filter(|bitrate| *bitrate > 0)?;
                    Some((
                        bitrate,
                        nonempty(&entry["sDisplayName"])
                            .map_or_else(|| format!("{bitrate} kbps"), str::to_owned),
                    ))
                }),
            );
            for (bitrate, quality) in quality {
                if let Some(url) = huya_url(line, stem, bitrate, now, uid) {
                    add_option(
                        &mut result,
                        url.as_str(),
                        protocol,
                        &name,
                        &quality,
                        Some(bitrate),
                    );
                }
            }
        }
    }
    playable(result)
}

fn cookie_value<'a>(cookie: &'a str, name: &str) -> Option<&'a str> {
    cookie
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value)
}

struct Douyu<'a> {
    client: &'a Client,
    room: &'a str,
    referer: &'a str,
    cookie: String,
    did: String,
    enc: Value,
}

impl Douyu<'_> {
    async fn play(&self, rate: u64, cdn: &str) -> Result<Value> {
        let timestamp = (now_ms() / 1000).to_string();
        let key = nonempty(&self.enc["key"]).context("Missing Douyu signing key")?;
        let mut digest = nonempty(&self.enc["rand_str"])
            .context("Missing Douyu signing nonce")?
            .to_owned();
        let rounds = number(&self.enc["enc_time"])
            .filter(|rounds| *rounds <= 32)
            .context("Invalid Douyu signing rounds")?;
        for _ in 0..rounds {
            digest = md5(&format!("{digest}{key}"));
        }
        let suffix = if number(&self.enc["is_special"]) == Some(1) {
            String::new()
        } else {
            format!("{}{timestamp}", self.room)
        };
        let auth = md5(&format!("{digest}{key}{suffix}"));
        let endpoint = format!("https://www.douyu.com/lapi/live/getH5PlayV1/{}", self.room);
        let request = headers(self.client.post(endpoint), self.referer, &self.cookie).form(&[
            ("did", self.did.as_str()),
            ("tt", &timestamp),
            ("auth", &auth),
            ("cdn", cdn),
            ("rate", &rate.to_string()),
            (
                "enc_data",
                nonempty(&self.enc["enc_data"]).context("Missing Douyu signature descriptor")?,
            ),
            ("hevc", "0"),
            ("fa", "0"),
            ("ive", "0"),
            ("iar", "0"),
            ("ver", "Douyu_new"),
        ]);
        let value = read_json(request)
            .await
            .context("无法读取斗鱼播放接口响应")?;
        ensure!(
            value["error"] == 0 && value["data"].is_object(),
            "Douyu play API rejected the request"
        );
        Ok(value["data"].clone())
    }
}

fn douyu_numeric_room(info: &Value) -> Option<u64> {
    ["rid", "room_id"]
        .into_iter()
        .find_map(|field| number(&info[field]).filter(|id| (1..=999_999_999_999).contains(id)))
}

fn douyu_page_room(html: &str) -> Option<Value> {
    for marker in ["id=\"vike_pageContext\"", "id='vike_pageContext'"] {
        if let Some((_, tag)) = html.split_once(marker)
            && let Some((_, contents)) = tag.split_once('>')
            && let Some((json, _)) = contents.split_once("</script>")
            && let Some(context) = value_prefix(json)
            && let Some(info) = context.pointer("/pageProps/room/roomInfo/roomInfo")
            && douyu_numeric_room(info).is_some()
        {
            return Some(info.clone());
        }
    }

    // The desktop room page also streams metadata as JSON-encoded Next.js data.
    // Decode the string fragments in their original order without executing scripts.
    let mut flight = String::new();
    for (offset, marker) in html.match_indices("self.__next_f.push(") {
        if let Some(packet) = value_prefix(&html[offset + marker.len()..])
            && packet[0].as_u64() == Some(1)
            && let Some(data) = packet[1].as_str()
        {
            flight.push_str(data);
        }
    }
    flight
        .match_indices("\"roomInfo\"")
        .find_map(|(offset, key)| {
            let value = flight[offset + key.len()..]
                .trim_start()
                .strip_prefix(':')?;
            let payload = value_prefix(value)?;
            let info = payload.get("room")?;
            douyu_numeric_room(info)?;
            Some(info.clone())
        })
}

async fn douyu_room_page(client: &Client, referer: &str, cookie: &str) -> Result<Value> {
    let mut url = Url::parse(referer)?;
    let origin = url.origin();
    for _ in 0..3 {
        let response = headers(client.get(url.clone()), referer, cookie)
            .send()
            .await?;
        if !response.status().is_redirection() {
            let body = bytes(response).await?;
            return douyu_page_room(&String::from_utf8_lossy(&body))
                .context("斗鱼网页中找不到房间信息");
        }
        let location = response
            .headers()
            .get(LOCATION)
            .context("Missing room redirect")?;
        url = url.join(location.to_str()?)?;
        ensure!(
            url.origin() == origin && url.username().is_empty() && url.password().is_none(),
            "Unexpected Douyu room redirect"
        );
    }
    anyhow::bail!("Too many Douyu room redirects")
}

async fn douyu(client: &Client, room: &str, referer: &str, cookie: &str) -> Result<Value> {
    let info = match douyu_room_page(client, referer, cookie).await {
        Ok(info) => info,
        Err(page_error) => {
            let legacy = read_json(headers(
                client.get(format!("https://www.douyu.com/betard/{room}")),
                referer,
                cookie,
            ))
            .await
            .with_context(|| {
                format!("斗鱼直播间网页解析失败（{page_error:#}），备用房间接口也读取失败")
            })?;
            legacy["room"].clone()
        }
    };
    let room = douyu_numeric_room(&info)
        .context("斗鱼网页未提供真实房间号")?
        .to_string();
    let live = ["show_status", "showStatus"]
        .into_iter()
        .find_map(|field| number(&info[field]))
        != Some(2);
    let title = info
        .get("room_name")
        .or_else(|| info.get("roomName"))
        .unwrap_or(&Value::Null);
    let author = info
        .get("nickname")
        .or_else(|| info.get("owner_name"))
        .unwrap_or(&Value::Null);
    let mut result = make_result("Douyu", &room, title, author, referer, live);
    if !live {
        return Ok(result);
    }
    let did = cookie_value(cookie, "dy_did")
        .or_else(|| cookie_value(cookie, "acf_did"))
        .map_or_else(|| uuid::Uuid::new_v4().simple().to_string(), str::to_owned);
    let cookie = if cookie.is_empty() {
        format!("dy_did={did}; acf_did={did}")
    } else if cookie_value(cookie, "dy_did").is_none() {
        format!("{cookie}; dy_did={did}")
    } else {
        cookie.to_owned()
    };
    let enc = read_json(headers(
        client
            .get("https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption")
            .query(&[("did", &did)]),
        referer,
        &cookie,
    ))
    .await
    .context("无法读取斗鱼播放参数")?;
    ensure!(
        enc["error"] == 0,
        "Douyu signature API rejected the request"
    );
    let api = Douyu {
        client,
        room: &room,
        referer,
        cookie,
        did,
        enc: enc["data"].clone(),
    };
    let first = api.play(0, "").await?;
    let rates: Vec<u64> = std::iter::once(0)
        .chain(
            list(&first["multirates"])
                .iter()
                .filter_map(|rate| number(&rate["rate"]).filter(|rate| *rate != 0)),
        )
        .take(5)
        .collect();
    let cdns: Vec<_> = std::iter::once("")
        .chain(
            list(&first["cdnsWithName"])
                .iter()
                .filter_map(|cdn| nonempty(&cdn["cdn"])),
        )
        .take(3)
        .collect();
    let requests: Vec<(u64, String)> = rates
        .into_iter()
        .flat_map(|rate| {
            cdns.iter()
                .copied()
                .map(move |cdn| (rate, cdn.to_owned()))
        })
        .filter(|(rate, cdn)| *rate != 0 || !cdn.is_empty())
        .collect();
    let api = &api;
    use futures_util::StreamExt;
    let extra: Vec<_> = futures_util::stream::iter(requests)
        .map(|(rate, cdn)| async move {
            (
                rate,
                tokio::time::timeout(std::time::Duration::from_secs(6), api.play(rate, &cdn))
                    .await
                    .unwrap_or_else(|error| Err(error.into())),
            )
        })
        .buffer_unordered(3)
        .collect()
        .await;
    for (rate, data) in std::iter::once((0, Ok(first.clone()))).chain(extra) {
        let Ok(data) = data else {
            continue;
        };
        let actual = number(&data["rate"]).unwrap_or(rate);
        let variant = list(&first["multirates"])
            .iter()
            .find(|variant| number(&variant["rate"]) == Some(actual));
        let quality = variant
            .and_then(|variant| nonempty(&variant["name"]))
            .map_or_else(
                || {
                    if actual == 0 {
                        "Source".into()
                    } else {
                        format!("Rate {actual}")
                    }
                },
                str::to_owned,
            );
        let line = nonempty(&data["rtmp_cdn"]).unwrap_or("CDN");
        let joined = match (nonempty(&data["rtmp_url"]), nonempty(&data["rtmp_live"])) {
            (Some(base), Some(live)) => Some(format!(
                "{}/{}",
                base.trim_end_matches('/'),
                live.trim_start_matches('/')
            )),
            _ => None,
        };
        for (url, fallback) in [
            (joined.as_deref().unwrap_or(""), "flv"),
            (string(&data["flv_url"]), "flv"),
            (string(&data["hls_url"]), "hls"),
            (string(&data["stream_url"]), "flv"),
        ] {
            let detected = detect_proto(url, "");
            let protocol = if detected == "other" {
                fallback
            } else {
                detected
            };
            add_option(
                &mut result,
                url,
                protocol,
                line,
                &quality,
                variant.and_then(|variant| number(&variant["bit"])),
            );
        }
    }
    playable(result)
}

fn stream_room(node: &Value, depth: usize) -> Option<&Value> {
    if depth == 0 {
        return None;
    }
    if node["stream_url"].is_object()
        && (node.get("id_str").is_some() || node.get("title").is_some())
    {
        return Some(node);
    }
    match node {
        Value::Array(entries) => entries.iter().find_map(|item| stream_room(item, depth - 1)),
        Value::Object(entries) => entries
            .values()
            .find_map(|item| stream_room(item, depth - 1)),
        _ => None,
    }
}

fn douyin_page_data(html: &str) -> Option<Value> {
    if let Some((_, tag)) = html
        .split_once("id=\"RENDER_DATA\"")
        .or_else(|| html.split_once("id='RENDER_DATA'"))
        && let Some((_, text)) = tag.split_once('>')
        && let Some((text, _)) = text.split_once("</script>")
        && let Ok(decoded) = percent_encoding::percent_decode_str(text.trim()).decode_utf8()
        && let Some(parsed) = value_prefix(&decoded)
        && let Some(data) = stream_room(&parsed, 24)
    {
        return Some(data.clone());
    }
    let mut flight = String::new();
    for (offset, marker) in html.match_indices("self.__pace_f.push(") {
        let Some(packet) = value_prefix(&html[offset + marker.len()..]) else {
            continue;
        };
        let Some(chunk) = packet.get(1).and_then(Value::as_str) else {
            continue;
        };
        flight.push_str(chunk);
        let payload = chunk.split_once(':').map_or(chunk, |(_, data)| data);
        if let Some(parsed) = value_prefix(payload)
            && let Some(data) = stream_room(&parsed, 24)
        {
            return Some(data.clone());
        }
    }
    for line in flight.lines() {
        let payload = line.split_once(':').map_or(line, |(_, data)| data);
        if let Some(parsed) = value_prefix(payload)
            && let Some(data) = stream_room(&parsed, 24)
        {
            return Some(data.clone());
        }
    }
    flight.match_indices("\"room\"").find_map(|(offset, key)| {
        let value = flight[offset + key.len()..]
            .trim_start()
            .strip_prefix(':')?;
        let parsed = value_prefix(value)?;
        stream_room(&parsed, 24).cloned()
    })
}

async fn douyin(client: &Client, room: &str, referer: &str, cookie: &str) -> Result<Value> {
    let page = headers(client.get(referer), referer, cookie).send().await?;
    let ttwid = page
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter_map(|value| value.split(';').next())
        .find(|value| value.starts_with("ttwid="))
        .map(str::to_owned);
    let html = bytes(page).await?;
    let data = if let Some(data) = douyin_page_data(&String::from_utf8_lossy(&html)) {
        data
    } else {
        let cookie = match ttwid.filter(|_| cookie_value(cookie, "ttwid").is_none()) {
            Some(ttwid) if cookie.is_empty() => ttwid,
            Some(ttwid) => format!("{cookie}; {ttwid}"),
            None => cookie.to_owned(),
        };
        let api = read_json(
            headers(
                client.get("https://live.douyin.com/webcast/room/web/enter/"),
                referer,
                &cookie,
            )
            .query(&[
                ("aid", "6383"),
                ("app_name", "douyin_web"),
                ("live_id", "1"),
                ("device_platform", "web"),
                ("language", "zh-CN"),
                ("web_rid", room),
            ]),
        )
        .await?;
        let candidate = api["data"]["data"]
            .get(0)
            .or_else(|| api["data"].get("room"))
            .context("Douyin room data unavailable")?;
        ensure!(candidate.is_object(), "Douyin room data unavailable");
        candidate.clone()
    };
    let id = nonempty(&data["id_str"]).unwrap_or(room);
    let is_live = number(&data["status"]) != Some(4);
    let mut result = make_result(
        "Douyin",
        id,
        &data["title"],
        &data["owner"]["nickname"],
        referer,
        is_live,
    );
    if !is_live {
        return Ok(result);
    }
    let streams = &data["stream_url"];
    for (field, protocol) in [("flv_pull_url", "flv"), ("hls_pull_url_map", "hls")] {
        if let Some(qualities) = streams[field].as_object() {
            for (raw_quality, quality) in [
                ("ORIGIN", "Source"),
                ("FULL_HD1", "1080p"),
                ("HD1", "720p"),
                ("SD1", "SD"),
                ("SD2", "SD+"),
            ] {
                if let Some(url) = qualities
                    .get(raw_quality)
                    .or_else(|| qualities.get(&raw_quality.to_ascii_lowercase()))
                    .and_then(nonempty)
                {
                    add_option(&mut result, url, protocol, "Primary", quality, None);
                }
            }
            for (quality, url) in qualities {
                add_option(&mut result, string(url), protocol, "Primary", quality, None);
            }
        }
    }
    add_option(
        &mut result,
        string(&streams["hls_pull_url"]),
        "hls",
        "Primary",
        "Source",
        None,
    );
    playable(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_canonical_douyu_room_from_next_fragments() {
        let first = json!([1, "1:{\"roomInfo\":{\"room\":{\"room_id\":697"]);
        let second = json!([1, "9222,\"vipId\":6657,\"show_status\":1}}}"]);
        let html = format!(
            "<script>self.__next_f.push({first})</script><script>self.__next_f.push({second})</script>"
        );
        let info = douyu_page_room(&html).unwrap();
        assert_eq!(douyu_numeric_room(&info), Some(6979222));
        assert_eq!(info["vipId"], 6657);
    }

    #[test]
    fn reads_canonical_douyu_room_from_vike() {
        let html = r#"<script type="application/json" id="vike_pageContext">{"pageProps":{"room":{"roomInfo":{"roomInfo":{"rid":"6979222","vipId":6657}}}}}</script>"#;
        let info = douyu_page_room(html).unwrap();
        assert_eq!(douyu_numeric_room(&info), Some(6979222));
        assert!(douyu_page_room("<title>提示信息 -斗鱼</title>").is_none());
    }

    #[test]
    fn parses_embedded_huya_stream_and_adds_bitrate() {
        let html = r#"<script>var hyPlayerConfig={stream:{"data":[{"gameStreamInfoList":[{"sStreamName":"foo","sFlvUrl":"//flv.huya.com/live","sFlvAntiCode":"a=b&amp;c=d"}]}]}};</script>"#;
        let stream = huya_stream(html).unwrap();
        let url = huya_url(
            &stream["data"][0]["gameStreamInfoList"][0],
            "Flv",
            2000,
            0,
            0,
        )
        .unwrap();
        assert_eq!(
            url.as_str(),
            "https://flv.huya.com/live/foo.flv?a=b&c=d&ratio=2000"
        );
    }

    #[test]
    fn parses_percent_encoded_douyin_room() {
        let html = r#"<script id="RENDER_DATA">%7B%22room%22%3A%7B%22id_str%22%3A%2242%22%2C%22stream_url%22%3A%7B%7D%7D%7D</script>"#;
        assert_eq!(douyin_page_data(html).unwrap()["id_str"], "42");
    }

    #[test]
    fn parses_chunked_douyin_pace_f_room() {
        let first = json!([1, "1:{\"room\":{\"id_str\":\"99\","]);
        let second = json!([1, "\"stream_url\":{}}}"]);
        let html = format!(
            "<script>self.__pace_f.push({first})</script><script>self.__pace_f.push({second})</script>"
        );
        assert_eq!(douyin_page_data(&html).unwrap()["id_str"], "99");
    }
}
