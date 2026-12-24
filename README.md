# gxgeogebra

广学 GeoGebra 数学应用 PWA：在自有服务器上静态托管 GeoGebra 官方 Math Apps Bundle，并提供轻量离线缓存、可安装为桌面/手机应用，以及基于 IndexedDB 的本地作品库。

- 线上示例：<https://ggb.gxwtf.cn>
- 仓库：<https://github.com/gxwtf/geogebra>

> 本仓库只包含自写的页面壳、PWA 配置和更新脚本；**不包含 GeoGebra 资源**。GeoGebra 官方 bundle 由脚本按版本下载到本地（已被 `.gitignore` 忽略）。

## 功能

- **应用选择页 + 全屏应用**：打开站点先进入应用选择页（10 个应用卡片）；点选后进入对应应用，GeoGebra 占满整个视口，不再套固定顶栏。应用页右侧边缘只有一个可淡出的竖向悬浮小条：返回应用列表 / 我的作品 / 切换全屏（Fullscreen API）。
- **全部主流 GeoGebra 应用**：经典版（classic）、图形计算器（graphing）、几何（geometry）、3D 计算器（3d）、CAS 计算器（cas）、表格（spreadsheet）、概率（probability）、科学计算器（scientific）、笔记（notes）、计算器套件（suite）。
- **移动端软键盘适配**：应用页使用 `interactive-widget=resizes-content` + `visualViewport` 跟踪可见区域，软键盘弹出导致视口收缩时，容器与 GeoGebra 画布（`setSize`）跟随缩放，避免下半屏留白。
- **PWA**：提供 `manifest.webmanifest` 与自写 Service Worker，可安装到桌面/主屏幕；HTTPS 下支持离线打开。PWA 启动进入应用选择页 `/`，各应用地址为 `/?app=<id>`（manifest 的 shortcuts 直达常用应用）。
- **轻量离线**：只预缓存页面壳，GeoGebra 运行时资源按访问情况做运行时缓存（不会一次预缓存全部 100+ MB 资源）。
- **本地作品库**：使用 GeoGebra Apps API 的 `getBase64()` / `setBase64()` 把作品保存到浏览器 IndexedDB，支持保存、另存为、新建、打开、重命名、删除、导出/导入 `.ggb`；自动保存已命名作品；完全离线可用（仅当前设备/浏览器）。
- **自动追更新**：每晚由 systemd timer 触发一次检查；上游有更新则下载、校验、构建、全量冒烟、原子切换；保留最近 3 个版本，失败自动回滚。
- **手动回滚**：`scripts/apply-update.sh --rollback [版本名]`。

## 目录结构

```text
site/                        页面壳源码（随仓库提交）
  index.html                 应用页面
  app.js / styles.css        应用选择页、全屏应用页、本地作品库、视口/软键盘适配、全屏按钮、PWA 安装提示、SW 注册
  sw.js                      Service Worker 模板（构建时注入版本与缓存名）
  apps.json                  应用列表（唯一真源，冒烟测试也会读取）
  manifest.webmanifest       PWA 清单
  icons/                     PWA 图标（自己绘制，不使用 GeoGebra 官方 logo）
scripts/
  check-update.sh / .mjs     只检查上游最新版本，不下载不部署
  apply-update.sh / .mjs     下载 → 解压校验 → 构建 → 冒烟 → 切换 → 清理/回滚
  build.mjs                  构建页面壳到 dist/ 并生成 version.json
  smoke.mjs                  发布前冒烟（全部 app + PWA 离线 + 作品库保存恢复）
  deploy-smoke.sh            线上基线冒烟（可接发布流程）
  install-systemd-user.sh    安装用户级 systemd timer
  tools/make-icons.py        重新生成 PWA PNG 图标（开发用）
  lib/common.mjs             路径、版本比较、上游解析等公共代码
systemd/
  gxgeogebra-update.service  oneshot 更新任务（由 timer 触发，非常驻）
  gxgeogebra-update.timer    每晚 04:15（±5 分钟随机延迟）触发
vendor/                      运行时下载的上游资源（gitignore）
releases/                    发布快照目录（默认在 ~/releases/gxgeogebra，gitignore）
.cache/ / logs/              状态、下载暂存、日志（gitignore）
```

## 环境要求

- Node.js ≥ 20（开发时使用 v26）
- `bash`、`flock`、`unzip`、`curl`
- Playwright（发布前冒烟用）：可安装在项目或 `$HOME/node_modules`，需要一个 Chromium/Chrome/Edge；脚本默认优先使用 `/usr/bin/microsoft-edge`，找不到则用 Playwright 自带浏览器
- 静态 Web 服务器（如 nginx）+ HTTPS（Service Worker 与 PWA 安装要求 HTTPS）
- 可选：`pnpm`（`package.json` 提供 `build` / `check-update` / `apply-update` 脚本）

## 首次部署与构建

```bash
cd ~/gxgeogebra

# 1. 下载上游 bundle → 构建 → 冒烟 → 切换 current（首次部署可先跳过线上 URL 校验）
scripts/apply-update.sh --no-live-check

# 2. 配置好 HTTPS 静态站点后，可强制重建一次并启用线上校验
scripts/apply-update.sh --force
```

仅构建页面壳（需要本地已有对应版本的 `vendor/geogebra/<ver>/`）：

```bash
GGB_VERSION=5.4.940.0 pnpm build
# 或：node scripts/build.mjs --version 5.4.940.0 --out dist
```

### 静态服务器（nginx 等）需要满足

- `/` 指向最近发布快照的 `dist/`（即 `<releases>/current/dist`）
- `/vendor/geogebra/` 指向项目的 `vendor/geogebra/` 目录（版本化路径，可长缓存）
- 缓存策略：
  - `/vendor/geogebra/`：`Cache-Control: public, max-age=31536000, immutable`
  - `/sw.js`、`/`、`/index.html`、`/version.json`、壳 JS/CSS/JSON：`no-cache`（或 `sw.js` 用 `no-cache, no-store, must-revalidate`）
  - `/icons/`：可缓存数天
- MIME：
  - `.webmanifest` → `application/manifest+json`
  - `.mjs` → `text/javascript`
- 站点需在 HTTPS 下提供服务；`/sw.js` 必须位于站点根路径（作用域 `/`）。
- 如果前面有 CDN/代理，不要缓存或改写 `sw.js`、`version.json`。

> 设计说明：页面壳的发布快照与 GeoGebra 资源目录分开。升级时只切换 `current` 软链；旧版本资源目录保留一轮，避免已打开的旧页面在切换瞬间拿不到旧 chunk。

## 自动/手动更新

### 检查更新

```bash
scripts/check-update.sh            # 人类可读
scripts/check-update.sh --json     # JSON
scripts/check-update.sh --exit-code # 有新版本时退出码 10
```

上游地址为 `https://download.geogebra.org/package/geogebra-math-apps-bundle`，脚本跟随重定向解析版本号（形如 `5.4.940.0`）。

### 应用更新

```bash
scripts/apply-update.sh                      # 追最新：有新版本才更新（timer 调用）
scripts/apply-update.sh --version 5.4.940.0  # 指定版本
scripts/apply-update.sh --force              # 同版本也重新构建发布（改了壳代码后用）
scripts/apply-update.sh --rollback           # 回滚到上一个版本
scripts/apply-update.sh --rollback 20261225-005531-5.4.940.0
scripts/apply-update.sh --no-live-check      # 跳过切换后的 HTTPS 线上校验
```

`apply-update.sh` 的步骤：

1. 用 `flock` 保证同时只有一个更新任务；
2. 解析最新版本并与当前 `current/dist/version.json` 比较；同版本且非 `--force` 时直接退出；
3. 下载 zip 到 `.cache/downloads/`（已存在且完整则复用），`unzip -tq` 校验完整性并记录 SHA256；
4. 只解压 `GeoGebra/deployggb.js`、`HTML5/5.0/web3d/*`、`HTML5/5.0/css/*`、`README.txt` 到 `vendor/geogebra/<ver>/`（原子替换）；
5. 构建页面壳到 `releases/.staging-*`，生成带新版本号的 `sw.js` 与 `version.json`；
6. 跑 `scripts/smoke.mjs`：静态基线、10 个 app 逐个加载并计算、PWA 在线→受控→断网重载计算、本地作品库保存并恢复；失败则不切换线上；
7. 原子切换 `current` 软链并写 `vendor/geogebra/LATEST`；
8. 走 `https://<站点>/version.json`、首页、manifest、bundle 入口资源做线上校验；失败则自动把 `current` 切回上一个版本并记录；
9. 成功后清理：保留最近 3 个发布目录、删除不再被引用的 vendor 版本、清空下载缓存、清理陈旧临时目录。

### 暂停自动更新

临时不希望夜间自动升级时，在项目根目录创建 `HOLD` 文件：

```bash
touch HOLD      # 恢复：rm HOLD
```

`apply-update.sh` 会记录日志并跳过（`--force` 仍可强制执行）。

### systemd timer（定时触发，非常驻）

```bash
scripts/install-systemd-user.sh
```

这会安装并启用用户级单元 `gxgeogebra-update.timer` + `gxgeogebra-update.service`：

- `OnCalendar=*-*-* 04:15:00`，`RandomizedDelaySec=5min`，`Persistent=true`
- `Type=oneshot`，执行完即退出，没有常驻进程
- 手动立即跑一次：`systemctl --user start gxgeogebra-update.service`
- 查看下次运行：`systemctl --user list-timers gxgeogebra-update.timer`
- 查看日志：`journalctl --user -u gxgeogebra-update.service -n 50` 或 `logs/update.log`
- 部署记录也会追加 JSON 行到 `~/deploy-log.jsonl`（可用 `GXGEOGRA_DEPLOY_LOG` 覆盖）

## PWA 与离线说明

- **安装**：Chrome/Edge（桌面、Android）会显示「安装应用」按钮；iOS Safari 需通过「分享 → 添加到主屏幕」安装；微信内置浏览器不支持安装，请用系统浏览器打开。
- **Service Worker 策略**：
  - 预缓存壳文件（HTML/JS/CSS/manifest/图标/`deployggb.js`），壳请求网络优先、离线回退缓存；
  - `/vendor/geogebra/` 下资源缓存优先、运行时写入缓存；同一 URL 并发请求去重；
  - 导航请求网络优先，离线回退缓存的 `index.html`；
  - 跨域请求（GeoGebra 官网素材/账号等）不拦截；
  - 缓存名包含 GeoGebra 版本与壳哈希，新 SW 激活时清理旧缓存。
- **轻量离线**：首次在线访问并加载某个 app 后，该 app 实际加载过的资源会被缓存，之后断网重新打开仍可用；未使用过的 app 或未触发过的懒加载功能，需要先联网加载一次。没有做全量 100+ MB 预缓存。
- **本地作品库**：保存在浏览器 IndexedDB（库名 `gxgeogebra-library`，表 `works`），不同设备/浏览器之间不自动同步；可导出 `.ggb` 文件自行传递。已命名作品每 20 秒及页面隐藏时自动保存。应用选择页和每个应用页都可以打开作品库（应用选择页里只读列表/重命名/导出/删除，点击打开会进入对应应用）。
- **应用页控制**：右侧边缘的竖向悬浮条默认半透明，悬停/聚焦变清晰，包含「应用」（返回选择页）、「作品」（打开作品库）、「全屏」（浏览器全屏）三个图标按钮，不遮挡 GeoGebra 顶部工具栏和底部软键盘。已安装 PWA 在移动端本身即独立窗口全屏显示。
- **官网在线功能**（登录账号、云端素材 `material_id`、分享等）不在离线范围内：应用仍保留 GeoGebra 原生菜单，联网且能访问 `geogebra.org` 时可能可用，但依赖上游接口与服务条款，不作保证。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `GXGEOGRA_SITE_DOMAIN` | `ggb.gxwtf.cn` | 线上校验使用的域名 |
| `GXGEOGRA_SITE_URL` | `https://ggb.gxwtf.cn` | 写入 `version.json` 的站点地址 |
| `GXGEOGRA_RELEASES_DIR` | `~/releases/gxgeogebra` | 发布快照目录 |
| `GXGEOGRA_DEPLOY_LOG` | `~/deploy-log.jsonl` | 部署记录追加位置 |
| `SMOKE_READY_TIMEOUT` | `60000` | 冒烟等待单个 app 就绪的超时（毫秒） |

## 冒烟测试说明

`scripts/smoke.mjs` 会启动本地静态服务器与无头浏览器，依次检查：

1. 首页、manifest（含 MIME 与图标存在）、`version.json`、`deployggb.js`，以及应用选择页（卡片数量与链接）；
2. `site/apps.json` 中全部 app 加载、执行 `evalCommand('smoke_a=1+1')`、`getBase64()` 非空，且启动期间无外网请求、无页面错误；
3. PWA：在线加载 → SW 接管 → 在线刷新 → 视口收缩（模拟软键盘，390×460）后容器高度跟随且仍可计算 → 断网刷新后仍能计算 `smoke_b=2+3`；
4. 本地作品库：保存一个含 `lib_a=7` 的作品，重新带 `open=<id>` 打开后仍能读到 `lib_a=7`。

调试提示：GeoGebra 的 GWT 加载器在 `127.0.0.1` / `localhost` 下会把主脚本放进隐藏 iframe 加载（绕过 Service Worker），而线上域名走主页面 `fetch`。因此冒烟在本地 URL 上统一附加 `&GeoGebraDebug=false`，强制走线上相同的加载路径；正式页面不需要这个参数。

## 许可与署名

- 本仓库的自写壳代码与脚本用于托管 GeoGebra 应用。
- 运行时会从官方下载 [GeoGebra Math Apps Bundle](https://download.geogebra.org/package/geogebra-math-apps-bundle)，其使用受 [GeoGebra License](https://www.geogebra.org/license) 约束：**仅限非商业用途**，需署名（名称、版权声明与官网链接，官方要求版权声明为 `Made with GeoGebra®`）；语言文件、界面图像/样式等另有 CC BY-NC-SA 4.0 条款。商业用途需联系 GeoGebra 获取商业许可。
- 页面「我的作品」抽屉底部保留了 `Made with GeoGebra®` 与 License 链接。
- 上游 bundle 不提交到本仓库；PWA 图标为本项目自行绘制，不使用 GeoGebra 官方 logo。
