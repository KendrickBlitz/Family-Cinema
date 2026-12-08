#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/4] 初始化环境变量 .env"
DETECTED_LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' || echo "127.0.0.1")
[ -z "$DETECTED_LAN_IP" ] && DETECTED_LAN_IP="127.0.0.1"

if [ ! -f .env ]; then
  cp .env.example .env
  RAND_JWT=$(openssl rand -hex 24)
  RAND_LK_KEY="API$(openssl rand -hex 8)"
  RAND_LK_SECRET=$(openssl rand -hex 24)
  RAND_HOST_PWD="host_$(openssl rand -hex 6)"
  DETECTED_PUB_IP=$(curl -s4 --max-time 4 ifconfig.me || curl -s4 --max-time 4 api.ipify.org || echo "")

  sed -i "s|replace_with_random_jwt_secret|${RAND_JWT}|g" .env
  sed -i "s|replace_with_livekit_key|${RAND_LK_KEY}|g" .env
  sed -i "s|replace_with_livekit_secret|${RAND_LK_SECRET}|g" .env
  sed -i "s|change_this_host_secret_2026|${RAND_HOST_PWD}|g" .env
  sed -i "s|^LAN_IP=.*|LAN_IP=${DETECTED_LAN_IP}|g" .env
  if [ -n "$DETECTED_PUB_IP" ]; then
    sed -i "s|^PUBLIC_IP=.*|PUBLIC_IP=${DETECTED_PUB_IP}|g" .env
  fi
  echo "    已生成 .env (LAN_IP=${DETECTED_LAN_IP}, PUBLIC_IP=${DETECTED_PUB_IP:-未探测到})"
  echo "    默认房主口令 HOST_PASSWORD=${RAND_HOST_PWD}"
else
  echo "    .env 已存在，保留现有配置"
fi

set -a
source .env
set +a

EFF_LAN_IP="${LAN_IP:-$DETECTED_LAN_IP}"
MODE="${DEPLOY_MODE:-home_hybrid}"

echo "==> [2/4] 按拓扑模式 (${MODE}) 渲染 LiveKit 与 Caddy 配置"
if [ "$MODE" = "cloud" ] && [ -n "${PUBLIC_IP:-}" ]; then
  # 云服务器单网卡 NAT（如阿里云/腾讯云 VPC）：显式指定公网 node_ip
  RTC_BLOCK="  use_external_ip: false\n  node_ip: \"${PUBLIC_IP}\""
elif [ "$MODE" = "lan_only" ]; then
  # 纯局域网模式：仅广播内网 IP，零外网探测
  RTC_BLOCK="  use_external_ip: false\n  node_ip: \"${EFF_LAN_IP}\""
else
  # 家庭 NAS 混合模式 (home_hybrid)：同时保留局域网网卡 Host Candidate（供家里设备千兆内网 0 流量直连）并通过 STUN 发现公网 IP（供 2~4 名外网好友家宽直连）
  RTC_BLOCK="  use_external_ip: true"
fi

awk -v rtc="$RTC_BLOCK" \
    -v k="${LIVEKIT_API_KEY}" \
    -v s="${LIVEKIT_API_SECRET}" '
{
  gsub(/__RTC_IP_CONFIG__/, rtc);
  gsub(/__LIVEKIT_API_KEY__/, k);
  gsub(/__LIVEKIT_API_SECRET__/, s);
  print
}' config/livekit.yaml.template > config/livekit.yaml

if [ "$MODE" = "lan_only" ] || [ "${DOMAIN:-localhost}" = "localhost" ] || [ "${DOMAIN:-}" = "room.example.com" ]; then
  # 无真实公网域名或家宽测试时，所有主机名走内置自签 TLS，防止 ACME 申请卡死
  DOMAIN_BLOCK="https://${DOMAIN:-localhost} {\n    tls internal\n    import syncstage_routes\n}"
elif [ "${HTTPS_PORT:-443}" != "443" ]; then
  # 家宽封锁 80/443 使用自定义端口（如 8443）时默认启用 tls internal（若配了 DNS-01 插件可改为 dns provider）
  DOMAIN_BLOCK="https://${DOMAIN} {\n    tls internal\n    import syncstage_routes\n}"
else
  DOMAIN_BLOCK="${DOMAIN} {\n    import syncstage_routes\n}"
fi

awk -v email="${ACME_EMAIL:-admin@example.com}" \
    -v dblock="$DOMAIN_BLOCK" \
    -v lan="${EFF_LAN_IP}" '
{
  gsub(/__ACME_EMAIL__/, email);
  gsub(/__DOMAIN_BLOCK__/, dblock);
  gsub(/__LAN_IP__/, lan);
  print
}' config/Caddyfile.template > config/Caddyfile

echo "==> [3/4] 初始化数据与示例 NAS 影库目录"
mkdir -p data/sounds data/clips data/nas_movies
if [ -n "${NAS_MEDIA_DIR:-}" ] && [ ! -d "${NAS_MEDIA_DIR}" ]; then
  mkdir -p "${NAS_MEDIA_DIR}" 2>/dev/null || true
fi

# 生成一段 5 秒测试 MP4 放入默认示例影库，方便首次开箱即测 NAS 拉片功能
if command -v ffmpeg >/dev/null 2>&1 && [ ! -f data/nas_movies/sample_theater_test.mp4 ]; then
  ffmpeg -y -loglevel error \
    -f lavfi -i "testsrc=duration=6:size=1280x720:rate=30" \
    -f lavfi -i "sine=frequency=523.25:duration=6" \
    -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest \
    data/nas_movies/sample_theater_test.mp4 || true
fi

echo "==> [4/4] 初始化完成！"
echo "    局域网直连地址: https://${EFF_LAN_IP}:${HTTPS_PORT:-8443}"
if [ -n "${DOMAIN:-}" ] && [ "${DOMAIN}" != "localhost" ]; then
  echo "    公网访问地址:   https://${DOMAIN}:${HTTPS_PORT:-8443}"
fi
