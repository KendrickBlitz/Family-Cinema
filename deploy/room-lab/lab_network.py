"""Read only the two private IPv4 settings shared with Docker Compose."""
import ipaddress
import os
from pathlib import Path

ENV_FILE = Path(__file__).resolve().with_name(".env")
KEYS = ("SYNCSTAGE_LAN_IP", "SYNCSTAGE_GATEWAY_IP")
PRIVATE = tuple(map(ipaddress.IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def addresses():
    values = {}
    if ENV_FILE.is_file():
        for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
            key, sep, raw = line.partition("=")
            key = key.strip()
            if key not in KEYS:
                continue
            if not sep or key in values:
                raise ValueError(f"Invalid or duplicate {key}")
            values[key] = raw.partition("#")[0].strip().strip("'\"")
    result = []
    for key in KEYS:
        try:
            addr = ipaddress.IPv4Address(os.environ.get(key, values.get(key, "")))
        except ValueError:
            raise ValueError(f"Set {key} in the deployment .env or environment") from None
        if not any(addr in subnet for subnet in PRIVATE):
            raise ValueError(f"{key} must be an RFC 1918 address")
        result.append(str(addr))
    if result[0] == result[1]:
        raise ValueError("Host and gateway must differ")
    return tuple(result)


if __name__ == "__main__":
    addresses()
    print("LAN settings valid")
