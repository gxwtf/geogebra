#!/bin/bash
# 安装/更新用户级 systemd timer（每晚 04:15 左右跑一次 apply-update.sh，非常驻服务）。
# 用法：scripts/install-systemd-user.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT_DIR="$(pwd)"
if [ "$PROJECT_DIR" != "$HOME/gxgeogebra" ]; then echo "提示：systemd 单元按 ~/gxgeogebra 编写，当前目录为 $PROJECT_DIR（请自行调整 WorkingDirectory/ExecStart）" >&2; fi

UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"
install -m 644 systemd/gxgeogebra-update.service "$UNIT_DIR/gxgeogebra-update.service"
install -m 644 systemd/gxgeogebra-update.timer "$UNIT_DIR/gxgeogebra-update.timer"
systemctl --user daemon-reload
systemctl --user enable --now gxgeogebra-update.timer
systemctl --user --no-pager list-timers gxgeogebra-update.timer
echo "已安装：$(systemctl --user is-enabled gxgeogebra-update.timer) / $(systemctl --user is-active gxgeogebra-update.timer)"
echo "手动触发一次：systemctl --user start gxgeogebra-update.service"
echo "查看日志：journalctl --user -u gxgeogebra-update.service -n 50 --no-pager"
