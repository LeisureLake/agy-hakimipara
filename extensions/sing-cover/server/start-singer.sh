#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export HAKIMI_SINGER_PORT="${HAKIMI_SINGER_PORT:-3199}"
echo "[hakimi-singer] 启动本地服务 http://127.0.0.1:${HAKIMI_SINGER_PORT}/healthz ..."
exec python3 "${SCRIPT_DIR}/hakimi_singer.py"
