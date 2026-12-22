#!/bin/sh
# Only for a one-interface, isolated test network. No host media port published.
set -eu
if [ "${LAB_EXCLUSIVE:-}" = 1 ] && [ "$(id -u)" = 0 ]; then
  exec 3</tls/privkey.pem 4</tls/fullchain.pem
  exec setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs /bin/sh -eu -c '
    umask 077
    cat <&3 > /run/lab/key.pem
    cat <&4 > /run/lab/cert.pem
    exec 3<&- 4<&-
    exec sh /lab/media.sh
  '
fi
set -- $(hostname -i)
test "$#" = 1
case "$1" in
  *[!0-9.]*|'') exit 1 ;;
esac
export NODE_IP="$1"
umask 077
cat > /run/lab/config.yaml <<EOF
port: 7880
rtc:
  use_external_ip: false
  use_ice_lite: true
  tcp_port: 17881
  udp_port: 17882
turn:
  enabled: true
  external_tls: true
  tls_port: 5349
  domain: cinema.superbingbing.cn
  allow_restricted_peer_cidrs: ["$NODE_IP/32"]
room:
  empty_timeout: 60
  departure_timeout: 15
  max_participants: 3
logging:
  level: warn
EOF
if [ "${LAB_EXCLUSIVE:-}" = 1 ]; then
  sed -i -e '/^  external_tls:/d' -e 's/^  tls_port: 5349$/  tls_port: 443/' \
    -e '/^  tls_port: 443$/a\  cert_file: /run/lab/cert.pem\n  key_file: /run/lab/key.pem' /run/lab/config.yaml
fi
exec /lab/livekit-server --config /run/lab/config.yaml
