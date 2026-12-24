#!/bin/bash
# 下载上游 GeoGebra 最新 bundle → 构建 → 冒烟 → 原子切换 → 保留 3 个版本 / 失败自动回滚。
# 用法：
#   scripts/apply-update.sh                     # 自动追最新（每晚 timer 调用）
#   scripts/apply-update.sh --version 5.4.940.0 # 指定版本
#   scripts/apply-update.sh --force             # 同版本也重新构建发布（更新壳代码后使用）
#   scripts/apply-update.sh --rollback [版本名]  # 手动回滚到上一个/指定版本
#   scripts/apply-update.sh --no-live-check     # 跳过切换后的线上 URL 校验（首次部署前调试用）
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .cache
exec 9>.cache/update.lock
if ! flock -n 9; then
  echo "另一个 gxgeogebra 更新任务正在运行，跳过本次。" >&2
  exit 75
fi
exec node scripts/apply-update.mjs "$@"
