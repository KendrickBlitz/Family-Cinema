"""One bounded check per cron tick. No secrets, addresses or room IDs in logs."""
from pathlib import Path
from lab_network import addresses
import hashlib
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
HOST = "cinema.superbingbing.cn"
STATE = ROOT / ".media-watch.json"
PORTS = ("17882 UDP", "17881 TCP", "13478 UDP")


def run(*cmd, stdin=None, timeout=15):
    return subprocess.run(cmd, cwd=ROOT, input=stdin, text=True, capture_output=True,
                          timeout=timeout, check=True).stdout.strip()


def atomic(path, text):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", dir=path.parent, prefix=path.name + ".", suffix=".tmp", delete=False
        ) as out:
            temp = Path(out.name)
            temp.chmod(0o600)
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
    except BaseException:
        if temp is not None:
            temp.unlink(missing_ok=True)
        raise


def node_ip(lines):
    values = [s[8:] for s in lines if s.startswith("NODE_IP=")]
    if len(values) != 1:
        raise ValueError("NODE_IP")
    return values[0]


def inspect():
    # The existing gateway tool refuses non-public WAN IPs and DDNS mismatches.
    ip = socket.gethostbyname(HOST)
    lines = run(sys.executable, "media-ports.py", "check").splitlines()
    if lines[0] != "WAN matches DNS" or socket.gethostbyname(HOST) != ip:
        raise ValueError("unstable DDNS")
    states = [line.split()[2] for line in lines[1:]]
    if len(states) != 3 or any(not line.startswith(name + " ") for name, line in zip(PORTS, lines[1:])):
        raise ValueError("unknown gateway")
    if any(x not in ("free", "lab") for x in states):
        raise ValueError("port conflict")
    actual = json.loads(run("docker", "inspect", "-f", "{{json .Config.Env}}", "cinema-lab-livekit"))
    expected = (ROOT / "media.env").read_text().splitlines()
    return ip, "free" in states, node_ip(expected) != ip, node_ip(actual) != ip


def verify_tls():
    # Check LAN listener, certificate chain and hostname. This cannot test WAN ingress.
    ctx = ssl.create_default_context()
    with socket.create_connection((addresses()[0], 443), timeout=4) as conn:
        with ctx.wrap_socket(conn, server_hostname=HOST):
            pass


def service(action, ip):
    tls = []
    if action == "probe":
        port = run("docker", "inspect", "-f", '{{index .Config.Labels "syncstage.turn-tls"}}',
                   "cinema-lab-livekit")
        if port == "443":
            verify_tls()
            tls.append(HOST)
    return run("docker", "exec", "-i", "-w", "/app", "cinema-lab", "node",
               "--input-type=module", "-", action, ip, *tls,
               stdin=(ROOT / "media-probe.mjs").read_text())


def repair(ip, missing, stale, restart):
    if missing:
        run(sys.executable, "media-ports.py", "add", timeout=30)
    if stale:
        path = ROOT / "media.env"
        lines = path.read_text().splitlines()
        node_ip(lines)
        atomic(path, "\n".join("NODE_IP=" + ip if s.startswith("NODE_IP=") else s for s in lines) + "\n")
    if restart:
        run("docker", "compose", "--profile", "media", "up", "-d", "--no-deps",
            "--force-recreate", "livekit", timeout=45)
        time.sleep(3)


def tick(state, now, save):
    snapshot = inspect()
    ip, missing, stale, restart = snapshot
    # Even if env and WAN agree, sample a real authenticated ICE handshake
    # periodically while empty. Never restart solely for an ambiguous probe.
    if service("idle", ip) != "idle":
        state.pop("pending", None)
        return "busy-deferred" if any(snapshot[1:]) else "busy"
    if not any(snapshot[1:]):
        state.pop("pending", None)
        if now - state.get("verified", 0) < 900:
            return "ok"
        if service("probe", ip) != "verified":
            raise RuntimeError("probe")
        state["verified"] = now
        return "verified"
    target = hashlib.sha256(repr(snapshot).encode()).hexdigest()
    if state.get("pending") != target or now - state.get("seen", 0) > 150:
        state.update(pending=target, seen=now)
        return "confirming"
    if now - state["seen"] < 45 or now - state.get("last", 0) < 300:
        return "cooldown"
    if inspect() != snapshot or service("idle", ip) != "idle":
        state.pop("pending", None)
        return "changed-deferred"
    state.update(last=now, verified=0)
    state.pop("pending", None)
    save(state)
    repair(*snapshot)
    if inspect() != (ip, False, False, False) or service("probe", ip) != "verified":
        raise RuntimeError("verification")
    state["verified"] = now
    return "repaired"


def main():
    import fcntl
    import syslog
    os.umask(0o077)
    with (ROOT / ".media-watch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(STATE.read_text()) if STATE.exists() else {}
        def save(value):
            atomic(STATE, json.dumps(value))
        try:
            result = tick(state, int(time.time()), save)
        except Exception as error:
            result = "check-failed-" + type(error).__name__
            if isinstance(error, subprocess.CalledProcessError) and "WAN/DDNS mismatch" in error.stderr:
                result = "waiting-ddns"
            state.pop("pending", None)
        if result != state.get("status"):
            state["status"] = result
            syslog.syslog(syslog.LOG_WARNING if "failed" in result else syslog.LOG_NOTICE,
                          "SyncStage media " + result)
        save(state)
        print(result)
        return int("failed" in result)


if __name__ == "__main__":
    sys.exit(main())
