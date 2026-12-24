# gxgeogebra

广学 GeoGebra 数学应用 PWA：在自有服务器上静态托管 GeoGebra 官方 Math Apps Bundle，提供应用选择页与**每个应用独立的纯应用页面**，并支持安装为 PWA / 轻量离线缓存。

- 线上示例：<https://ggb.gxwtf.cn>
- 仓库：<https://github.com/gxwtf/geogebra>

> 本仓库只包含页面模板、PWA 配置和更新脚本；**不包含 GeoGebra 资源**。GeoGebra 官方 bundle 由脚本按版本下载到本地（已被 `.gitignore` 忽略）。

## 设计原则

- **还原官网体验**：每个应用页面采用与 GeoGebra 官网相同的启动方式——直接加载 `web3d.nocache.js` GWT 模块，通过 `#ggw.geogebraweb` 的 `data-param-app="true"` / `data-param-appname` 以全屏应用模式启动。不注入顶栏/工具栏/悬浮按钮/作品库，不做自定义尺寸调整或键盘视口处理，由 GeoGebra 自己负责铺满视口、最大化/缩放跟随（无边框）。
- **每个应用独立页面**：`/classic/`、`/graphing/`、`/geometry/`、`/3d/`、`/cas/`、`/spreadsheet/`、`/probability/`、`/scientific/`、`/notes/`、`/suite/`。
- **应用选择页**：`/` 只放 10 个应用入口卡片与许可证署名。
- **PWA**：每个页面只注册 `manifest` 与 Service Worker；Service Worker 负责预缓存页面壳与运行时缓存 GeoGebra 资源，支持离线打开。
- **不保存用户作品**：没有本地作品库；GeoGebra 原生菜单里的本地保存/打开 `.ggb` 等由 GeoGebra 自己提供。

## 目录结构

```text
site/                        页面模板与静态资源（随仓库提交）
  launcher-template.html     应用选择页模板（构建时注入应用卡片）
  app-template.html          单个应用页面模板（只有 GeoGebra applet）
  styles.css                 仅应用选择页使用
  sw.js                      Service Worker 模板（构建时注入版本、缓存名、应用页面路径）
  manifest.webmanifest       PWA 清单
  apps.json                  应用列表（id / 中文名 / 徽标 / 描述；构建与冒烟共用）
  icons/                    PWA 与应用图标（全部取自 GeoGebra 官网 /apps/icons/，含来源说明 README）
scripts/
  check-update.sh / .mjs     只检查上游最新版本，不下载不部署
  apply-update.sh / .mjs     下载 → 解压校验 → 构建 → 冒烟 → 切换 → 清理/回滚
  build.mjs                  生成 dist/（应用选择页、各应用页、SW、version.json）
  smoke.mjs                  发布前冒烟（静态基线、应用选择页、全部 app、PWA 离线）
  deploy-smoke.sh            线上基线冒烟（可接发布流程）
  install-systemd-user.sh    安装用户级 systemd timer
  lib/common.mjs             路径、版本比较、上游解析等公共代码
systemd/
  gxgeogebra-update.service  oneshot 更新任务（由 timer 触发，非常驻）
  gxgeogebra-update.timer    每晚 04:15（±5 分钟随机延迟）触发
vendor/                      运行时下载的上游资源（gitignore）
releases/                    发布快照目录（默认在 ~/releases/gxgeogebra，gitignore）
.cache/ / logs/              状态、下载暂存、日志（gitignore）
```

## 应用页面

构建时为 `site/apps.json` 里每个应用生成 `dist/<id>/index.html`。页面结构与 GeoGebra 官网应用页一致，除必要的 `<meta>` / `manifest` / 图标外，只有：

1. 官网同款全窗口 CSS：`html,body` 铺满视口，`body` 为 `position: fixed; width: 100%; height: 100%; overflow: hidden`；`<body class="<id> web3d application">`；
2. `<div id="ggw" class="geogebraweb" data-param-app="true" data-param-appname="<id>" data-param-usebrowserforjs="false" data-param-showappspicker="false" data-param-language="zh_CN" ...></div>`；
3. 本地 `/vendor/geogebra/<ver>/HTML5/5.0/web3d/js/properties_keys_zh-CN.js`；
4. 直接加载 `/vendor/geogebra/<ver>/HTML5/5.0/web3d/web3d.nocache.js`（GWT 模块启动，不经过 `deployggb.js` / `GGBApplet` 外壳）；
5. 注册 Service Worker（`/sw.js`）：首次访问等其接管后再动态加载 `web3d.nocache.js`（仅用于离线缓存，无可见 UI）。

**没有**自定义工具栏、没有本地作品库、没有 `resize` / `setSize` / `visualViewport` 处理，不修改 GeoGebra 内部样式；全窗口铺满、窗口最大化/缩放跟随、无边框均由 GeoGebra 自身的全屏应用模式完成。

应用列表（`site/apps.json`）：

| id | 名称 |
|---|---|
| `classic` | 经典版 |
| `graphing` | 图形计算器 |
| `geometry` | 几何 |
| `3d` | 3D 计算器 |
| `cas` | CAS 计算器 |
| `spreadsheet` | 表格 |
| `probability` | 概率 |
| `scientific` | 科学计算器 |
| `notes` | 笔记 |
| `suite` | 计算器套件 |

访问 `/` 显示应用选择页；旧链接 `/?app=<id>` 会通过脚本跳转到 `/<id>/`。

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

仅构建（需要本地已有对应版本的 `vendor/geogebra/<ver>/`）：

```bash
GGB_VERSION=5.4.940.0 pnpm build
# 或：node scripts/build.mjs --version 5.4.940.0 --out dist
```

### 静态服务器（nginx 等）需要满足

- `/` 指向最近发布快照的 `dist/`（即 `<releases>/current/dist`）；各应用页面是其中的 `<id>/index.html` 目录，服务器需要开启目录索引（`index index.html`）
- `/vendor/geogebra/` 指向项目的 `vendor/geogebra/` 目录（版本化路径，可长缓存）
- 缓存策略：
  - `/vendor/geogebra/`：`Cache-Control: public, max-age=31536000, immutable`
  - `/sw.js`、`/`、`/index.html`、各 `/<app>/` 页面、`/version.json`、`/styles.css`：`no-cache`（`sw.js` 用 `no-cache, no-store, must-revalidate`）
  - `/icons/`：可缓存数天
- MIME：`.webmanifest` → `application/manifest+json`；`.mjs` → `text/javascript`
- 站点需在 HTTPS 下提供服务；`/sw.js` 必须位于站点根路径（作用域 `/`）。
- 如果前面有 CDN/代理，不要缓存或改写 `sw.js`、`version.json`。

> 页面壳发布快照与 GeoGebra 资源目录分开。升级时只切换 `current` 软链；旧版本资源目录保留一轮，避免已打开的旧页面在切换瞬间拿不到旧 chunk。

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
scripts/apply-update.sh --force              # 同版本也重新构建发布（改了模板/脚本后用）
scripts/apply-update.sh --rollback           # 回滚到上一个版本
scripts/apply-update.sh --rollback 20261225-005531-5.4.940.0
scripts/apply-update.sh --no-live-check      # 跳过切换后的 HTTPS 线上校验
```

`apply-update.sh` 的步骤：

1. 用 `flock` 保证同时只有一个更新任务；
2. 解析最新版本并与当前 `current/dist/version.json` 比较；同版本且非 `--force` 时直接退出；
3. 下载 zip 到 `.cache/downloads/`（已存在且完整则复用），`unzip -tq` 校验完整性并记录 SHA256；
4. 只解压 `GeoGebra/deployggb.js`、`HTML5/5.0/web3d/*`、`HTML5/5.0/css/*`、`README.txt` 到 `vendor/geogebra/<ver>/`（原子替换）；
5. 构建页面到 `releases/.staging-*`，生成带新版本号的 `sw.js` 与 `version.json`；
6. 跑 `scripts/smoke.mjs`：静态基线、应用选择页、10 个 app 页面逐个加载并计算、PWA 在线→受控→断网重载计算；失败则不切换线上；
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

- **安装**：Chrome/Edge（桌面、Android）通过浏览器地址栏安装按钮安装；iOS Safari 通过「分享 → 添加到主屏幕」安装；微信内置浏览器不支持安装，请用系统浏览器打开。
- **Service Worker 策略**：
  - 预缓存：应用选择页、10 个应用页面、manifest、图标、`properties_keys_zh-CN.js`、`web3d.nocache.js`；
  - 导航请求：网络优先；离线时回退到同路径缓存（例如离线打开 `/classic/` 命中缓存的应用页），再退回选择页；
  - `/vendor/geogebra/` 下资源：缓存优先、运行时写入缓存（同 URL 并发去重）；
  - 跨域请求（GeoGebra 官网素材/账号等）：不拦截；
  - 缓存名包含 GeoGebra 版本与壳哈希，新 SW 激活时清理旧缓存。
- **轻量离线**：首次在线打开某个应用并加载完成后，该应用实际加载过的 GeoGebra 资源会被缓存，之后断网重新打开该应用仍可用；未使用过的应用或未触发过的懒加载功能需要先联网加载一次。不做全量 100+ MB 预缓存。
- **官网在线功能**（登录账号、云端素材 `material_id`、分享等）不在离线范围内：应用保留 GeoGebra 原生菜单，联网且能访问 `geogebra.org` 时可能可用，但依赖上游接口与服务条款，不作保证。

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

1. 静态基线：首页、manifest（含 MIME 与图标存在）、`version.json`、每个 `/<app>/` 页面存在且包含 `data-param-app="true"` / 正确 `appname`，且不含自定义 UI 或 `setSize` / `visualViewport` / `resize` 处理；
2. 应用选择页：卡片数量与链接（`/<app>/`）；
3. `site/apps.json` 中全部 app 页面加载、执行 `evalCommand('smoke_a=1+1')`、`getBase64()` 非空，且启动期间无外网请求、无页面错误；
4. 视口铺满与缩放：1200×800 下无边框铺满，放大到 1500×950、缩小到 390×460 后 GeoGebra 画面跟随视口且仍可计算；
5. PWA：在线加载 → SW 接管 → 在线刷新 → 断网刷新后仍能计算 `smoke_b=2+3`。

调试提示：GeoGebra 的 GWT 加载器在 `127.0.0.1` / `localhost` 下会把主脚本放进隐藏 iframe 加载（绕过 Service Worker），而线上域名走主页面 `fetch`。因此冒烟在本地 URL 上统一附加 `&GeoGebraDebug=false`，强制走线上相同的加载路径；正式页面不需要这个参数。

## 许可与署名

- 本仓库的自写页面模板与脚本用于托管 GeoGebra 应用。
- 运行时会从官方下载 [GeoGebra Math Apps Bundle](https://download.geogebra.org/package/geogebra-math-apps-bundle)，其使用受 [GeoGebra License](https://www.geogebra.org/license) 约束：**仅限非商业用途**，需署名（名称、版权声明与官网链接，官方要求版权声明为 `Made with GeoGebra®`）；语言文件、界面图像/样式等另有 CC BY-NC-SA 4.0 条款。商业用途需联系 GeoGebra 获取商业许可。
- 应用选择页页脚保留了 `Made with GeoGebra®` 与 License 链接。
- 上游 bundle 不提交到本仓库；`site/icons/` 下的图标取自 GeoGebra 官网 `/apps/icons/`（来源见 `site/icons/README.md`），属于 GeoGebra 界面图像资源，同样按 GeoGebra 非商业许可 / CC BY-NC-SA 4.0 使用。官网未提供独立图标的 classic / spreadsheet / probability 使用官方 GeoGebra 主图标。
