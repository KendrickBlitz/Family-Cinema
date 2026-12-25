use super::*;

#[test]
fn only_a_recent_drained_link_and_a_new_server_wake_are_live() {
    let mut inbox = LiveInbox::default();
    inbox.pushed.store(true, Ordering::Relaxed);
    assert!(!inbox.begin());
    inbox.drained = Some(Instant::now());
    assert!(!inbox.begin());
    inbox.drained = Some(Instant::now());
    inbox.pushed.store(true, Ordering::Relaxed);
    assert!(inbox.begin());
    assert!(!inbox.begin());
    inbox.drained = Some(Instant::now() - Duration::from_secs(35));
    inbox.pushed.store(true, Ordering::Relaxed);
    assert!(!inbox.begin());
}

fn directory(v: &mut Vault) -> Result<(Value, Value)> {
    let r = v.register("local", false, false)?;
    v.published()?;
    Ok((
        json!({"handle":v.viewer,"curve":v.curve,"sign":r["sign"],"edge":"friendship","ready":true}),
        r["keys"][0].clone(),
    ))
}

#[test]
fn private_read_position_stays_with_siblings_and_history_expires() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut a = Vault::open(&tmp.path().join("a"), "alice")?;
    let mut s = Vault::open(&tmp.path().join("s"), "alice")?;
    let mut b = Vault::open(&tmp.path().join("b"), "bobby")?;
    let (aa, ak) = directory(&mut a)?;
    let (ss, sk) = directory(&mut s)?;
    let (bb, _) = directory(&mut b)?;
    for v in [&mut a, &mut s] {
        sync(v, &[&aa, &ss], &[&bb])?;
        let code = v.view("", 0)?["deviceCode"].clone();
        v.confirm_devices(code.as_str().unwrap())?;
    }
    sync(&mut b, &[&bb], &[&aa, &ss])?;
    b.enqueue("alice", "hello", &Value::Null)?;
    let claims = json!({a.curve.clone():ak,s.curve.clone():sk});
    let msg = b.prepare(1, "alice", &claims)?;
    a.receive(&incoming(&msg, 0, &b, "bobby", false))?;
    s.receive(&incoming(&msg, 1, &b, "bobby", false))?;
    assert!(a.pending()?.is_empty());
    a.read("bobby")?;
    let fresh = s.register("local", false, true)?;
    let k = fresh["keys"][0].clone();
    s.published()?;
    let state = a.prepare(2, "bobby", &json!({s.curve.clone():k}))?;
    assert_eq!(state["action"], "state");
    assert_eq!(state["packets"].as_array().unwrap().len(), 1);
    assert_eq!(state["packets"][0]["target"], s.curve);
    s.receive(&incoming(&state, 0, &a, "bobby", true))?;
    assert_eq!(s.view("bobby", 0)?["cards"][0]["unread"], 0);
    s.db.execute("UPDATE lines SET stamp=0", [])?;
    s.local(&json!({"days":7,"quiet":true,"cinema":true}))?;
    assert!(s.view("bobby", 0)?["lines"].as_array().unwrap().is_empty());
    Ok(())
}

fn sync(v: &mut Vault, own: &[&Value], peers: &[&Value]) -> Result<()> {
    v.directory(&json!({"devices":own,"peers":peers,"pending":[],"settings":{"accept":true,"receipt":"none"}}))
}
fn incoming(packet: &Value, index: usize, source: &Vault, handle: &str, mine: bool) -> Value {
    let mut m = packet["packets"][index].clone();
    m["mid"] = packet["mid"].clone();
    m["edge"] = packet["edge"].clone();
    m["handle"] = json!(handle);
    m["source"] = json!(source.curve);
    m["mine"] = json!(mine);
    m["action"] = packet["action"].clone();
    m["undo"] = packet["undo"].clone();
    m
}

#[test]
fn sealed_offline_delivery_restarts_deduplicates_and_detects_identity_changes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
    let mut alice = Vault::open(&a, "alice")?;
    let mut bob = Vault::open(&b, "bobby")?;
    let (alice_id, _) = directory(&mut alice)?;
    let (bob_id, key) = directory(&mut bob)?;
    sync(&mut alice, &[&alice_id], &[&bob_id])?;
    sync(&mut bob, &[&bob_id], &[&alice_id])?;
    assert_eq!(
        alice.view("", 0)?["cards"][0]["safety"],
        bob.view("", 0)?["cards"][0]["safety"]
    );
    drop(bob);
    let text = "电影开始了 🎞️";
    alice.enqueue("bobby", text, &Value::Null)?;
    let seq = alice.pending()?[0].0;
    assert_eq!(alice.prepare(seq, "bobby", &Value::Null)?["op"], "claim");
    let msg = alice.prepare(
        seq,
        "bobby",
        &json!({bob_id["curve"].as_str().unwrap():key}),
    )?;
    drop(alice);
    let mut alice = Vault::open(&a, "alice")?;
    assert_eq!(alice.prepare(seq, "bobby", &Value::Null)?, msg);
    assert!(!msg.to_string().contains(text));
    assert!(
        !std::fs::read(&a)?
            .windows(text.len())
            .any(|w| w == text.as_bytes())
    );
    let msg = incoming(&msg, 0, &alice, "alice", false);
    let mut bob = Vault::open(&b, "bobby")?;
    let mut invalid = msg.clone();
    invalid["mid"] = json!("changed");
    assert!(bob.receive(&invalid).is_err());
    assert!(bob.receive(&msg)?);
    assert!(!bob.receive(&msg)?);
    let mid = msg["mid"].as_str().unwrap();
    assert!(!bob.may_notify("alice", mid, "", &bob.view("", 0)?)?);
    bob.local(&json!({"quiet":false,"cinema":false,"days":0}))?;
    assert!(bob.may_notify("alice", mid, "", &bob.view("", 0)?)?);
    assert!(!bob.may_notify("alice", mid, "alice", &bob.view("", 0)?)?);
    bob.mute("alice", true)?;
    assert!(!bob.may_notify("alice", mid, "", &bob.view("", 0)?)?);
    bob.mute("alice", false)?;
    let view = bob.view("alice", 0)?;
    assert_eq!(view["lines"][0]["text"], text);
    assert_eq!(view["cards"][0]["unread"], 1);
    bob.enqueue("alice", "收到", &Value::Null)?;
    let answer = bob.prepare(bob.pending()?[0].0, "alice", &Value::Null)?;
    let answer = incoming(&answer, 0, &bob, "bobby", false);
    alice.receive(&answer)?;
    assert_eq!(alice.view("bobby", 0)?["lines"][1]["text"], "收到");
    let mut new_bob = Vault::open(&tmp.path().join("new"), "bobby")?;
    sync(&mut alice, &[&alice_id], &[&directory(&mut new_bob)?.0])?;
    let card = alice.view("bobby", 0)?["cards"][0].clone();
    assert_eq!(card["changed"], true);
    assert!(alice.enqueue("bobby", "stop", &Value::Null).is_err());
    alice.trust("bobby", card["identity"].as_str().unwrap())?;
    assert!(alice.prepare(seq, "bobby", &Value::Null).is_err());
    Ok(())
}

#[test]
fn fanout_to_sibling_quote_and_recall_without_plaintext_snapshot() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut a = Vault::open(&tmp.path().join("a"), "alice")?;
    let mut s = Vault::open(&tmp.path().join("s"), "alice")?;
    let mut b = Vault::open(&tmp.path().join("b"), "bobby")?;
    let (aa, _) = directory(&mut a)?;
    let (ss, sk) = directory(&mut s)?;
    let (bb, bk) = directory(&mut b)?;
    for v in [&mut a, &mut s] {
        sync(v, &[&aa, &ss], &[&bb])?;
        assert!(!v.own_verified()?);
        let code = v.view("", 0)?["deviceCode"].clone();
        v.confirm_devices(code.as_str().unwrap())?;
    }
    sync(&mut b, &[&bb], &[&aa, &ss])?;
    let claims = json!({s.curve.clone():sk,b.curve.clone():bk});
    a.enqueue("bobby", "protected original", &Value::Null)?;
    let p = a.prepare(1, "bobby", &claims)?;
    assert_ne!(p["packets"][0]["body"], p["packets"][1]["body"]);
    a.status(1, "sent")?;
    s.receive(&incoming(&p, 1, &a, "bobby", true))?;
    b.receive(&incoming(&p, 0, &a, "alice", false))?;
    assert_eq!(s.view("bobby", 0)?["lines"][0]["mine"], true);
    let mid = p["mid"].as_str().unwrap();
    assert!(b.recall("alice", mid).is_err());
    a.enqueue("bobby", "followup", &json!({"id":mid,"mine":true}))?;
    let q = a.prepare(2, "bobby", &Value::Null)?;
    b.receive(&incoming(&q, 0, &a, "alice", false))?;
    assert_eq!(
        b.view("alice", 0)?["lines"][1]["quote"]["text"],
        "protected original"
    );
    a.recall("bobby", mid)?;
    let r = a.prepare(3, "bobby", &Value::Null)?;
    a.status(3, "sent")?;
    let mut invalid = incoming(&r, 0, &a, "alice", false);
    invalid["undo"] = json!("other");
    assert!(b.receive(&invalid).is_err());
    assert!(!b.receive(&incoming(&r, 0, &a, "alice", false))?);
    b.local(&json!({"quiet":false,"cinema":false,"days":0}))?;
    assert!(!b.may_notify("alice", mid, "", &b.view("", 0)?)?);
    s.receive(&incoming(&r, 1, &a, "bobby", true))?;
    for (v, name) in [(&a, "bobby"), (&s, "bobby"), (&b, "alice")] {
        let lines = v.view(name, 0)?["lines"].clone();
        assert_eq!(lines[0]["state"], "recalled");
        assert!(!lines.to_string().contains("protected original"));
    }
    b.mute("alice", true)?;
    assert_eq!(b.view("", 0)?["cards"][0]["muted"], true);
    Ok(())
}
