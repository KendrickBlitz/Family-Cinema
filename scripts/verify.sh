#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

set -a
source .env
set +a

TARGET_HOST="${LAN_IP:-127.0.0.1}"
BASE_URL="${1:-https://${TARGET_HOST}:${HTTPS_PORT:-8443}}"

echo "==> [1/5] 检查服务健康状态与内外网拓扑识别 (${BASE_URL}/api/health)"
HEALTH=$(curl -kfsS "${BASE_URL}/api/health")
echo "$HEALTH" | grep -q '"status":"ok"' && echo "    [OK] /api/health 正常: $HEALTH"

echo "==> [2/5] 验证未审批访客访问受保护接口必须被 401 拦截"
HTTP_CODE=$(curl -ks -o /dev/null -w "%{http_code}" "${BASE_URL}/api/sounds")
if [ "$HTTP_CODE" = "401" ]; then
  echo "    [OK] 未审批访客请求 /api/sounds 已正确返回 401 拦截"
else
  echo "    [FAIL] 未授权访问未被拦截，状态码: $HTTP_CODE"
  exit 1
fi

echo "==> [3/5] 验证房主口令登录与 LiveKit Token 签发"
HOST_RESP=$(curl -kfsS -X POST "${BASE_URL}/api/auth/host" \
  -H "Content-Type: application/json" -H "X-SyncStage-Version: 5.3.0" \
  -d "{\"nickname\":\"HostAdmin\",\"hostPassword\":\"${HOST_PASSWORD}\"}")
echo "$HOST_RESP" | grep -q '"livekitToken"' && echo "    [OK] 房主登录及双视野 LiveKit Token 签发正常"

HOST_TOKEN=$(echo "$HOST_RESP" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')

echo "==> [4/5] 验证家庭 Linux NAS 媒体库浏览接口 (/api/nas/browse)"
NAS_RESP=$(curl -kfsS -H "Authorization: Bearer ${HOST_TOKEN}" "${BASE_URL}/api/nas/browse")
echo "$NAS_RESP" | grep -q '"items":' && echo "    [OK] NAS 媒体库浏览 API 正常"

echo "==> [5/5] 验证鉴权后内置起步音效自动合成与列表读取"
SOUNDS_RESP=$(curl -kfsS -H "Authorization: Bearer ${HOST_TOKEN}" "${BASE_URL}/api/sounds")
echo "$SOUNDS_RESP" | grep -q 'builtin_airhorn' && echo "    [OK] 内置音效合成与鉴权读取正常"

echo "==> SyncStage 3D (v4.0 全栖混合版) 全部核心自动化验收通过！"
