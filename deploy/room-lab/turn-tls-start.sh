#!/bin/sh
# Entrypoint for the opt-in TLS overlay. Never modify the shared certificate.
set -eu
test -s /tls/fullchain.pem && test -s /tls/privkey.pem
test "$(cat /proc/sys/net/ipv4/ip_unprivileged_port_start)" -le 443
# Only the launcher needs access to the root-owned bind mounts. The media
# process gets mode-0600 files on the private tmpfs and no Linux capabilities.
exec 3</tls/privkey.pem 4</tls/fullchain.pem
exec setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs /bin/sh -eu -c '
  umask 077
  test "$(grep -c "^turn:$" /lk/config.yaml)" = 1
  test "$(grep -c "^  tls_port:" /lk/config.yaml || true)" = 0
  cat <&3 > /run/turn/privkey.pem
  cat <&4 > /run/turn/fullchain.pem
  exec 3<&- 4<&-
  sed "/^turn:$/a\\  tls_port: 443\\n  domain: cinema.superbingbing.cn\\n  cert_file: /run/turn/fullchain.pem\\n  key_file: /run/turn/privkey.pem" /lk/config.yaml > /run/turn/config.yaml
  exec /lk/livekit-server --config /run/turn/config.yaml
'
