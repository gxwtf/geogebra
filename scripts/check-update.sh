#!/bin/bash
# 检查 GeoGebra 上游是否有新版本（只检查不部署）。
# 用法：scripts/check-update.sh [--json] [--exit-code]
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/check-update.mjs "$@"
