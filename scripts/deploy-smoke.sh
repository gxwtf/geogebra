#!/bin/bash
# 线上基线冒烟（供静态发布流程的 smoke hook 调用）。
# 环境变量：APP_URL（默认 https://ggb.gxwtf.cn）、RESOLVE_IP（可选，强制解析到指定 IP 做本机校验）
set -euo pipefail
URL="${APP_URL:-https://ggb.gxwtf.cn}"
HOST="$(printf '%s' "$URL" | sed -E 's#^[a-z]+://##; s#/.*$##; s#:.*$##')"
CURL_OPTS=(--max-time 15)
if [ -n "${RESOLVE_IP:-}" ]; then
  CURL_OPTS+=(--resolve "${HOST}:443:${RESOLVE_IP}")
fi
html="$(curl -fsS "${CURL_OPTS[@]}" "$URL/")"
printf '%s' "$html" | grep -q 'GeoGebra'
curl -fsS "${CURL_OPTS[@]}" "$URL/manifest.webmanifest" | grep -q 'GeoGebra'
curl -fsS "${CURL_OPTS[@]}" "$URL/version.json" | grep -q '"ggbVersion"'
echo "gxgeogebra smoke OK: $URL"
