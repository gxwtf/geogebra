#!/usr/bin/env node
// 发布前冒烟：静态文件检查 + 全部 app 页面加载 + PWA 离线。
// 用法：node scripts/smoke.mjs --dist <distDir> [--vendor-root <projectRoot>] [--version <ver>] [--quick]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PROJECT_ROOT, HOME_DIR, readApps } from './lib/common.mjs';

const require = createRequire(import.meta.url);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function parseArgs(argv) {
  const args = { quick: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dist') args.dist = argv[++i];
    else if (a === '--vendor-root') args.vendorRoot = argv[++i];
    else if (a === '--version') args.version = argv[++i];
    else if (a === '--quick') args.quick = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法: node scripts/smoke.mjs --dist <distDir> [--vendor-root <dir>] [--version <ver>] [--quick]');
  process.exit(0);
}
if (!args.dist) {
  console.error('缺少 --dist');
  process.exit(2);
}
const distDir = path.resolve(args.dist);
const vendorRoot = path.resolve(args.vendorRoot || PROJECT_ROOT);
const advertisedVersion = args.version || JSON.parse(fs.readFileSync(path.join(distDir, 'version.json'), 'utf8')).ggbVersion;
const apps = readApps();

function log(msg) {
  console.log(`[smoke] ${msg}`);
}

function fail(msg) {
  throw new Error(msg);
}

function resolveStatic(root, pathname) {
  const decoded = decodeURIComponent(pathname);
  const norm = path.normalize(decoded).replace(/^([/\\])+/, '');
  const full = path.join(root, norm);
  if (!full.startsWith(root + path.sep) && full !== root) return null;
  if (fs.existsSync(full)) {
    const st = fs.statSync(full);
    if (st.isFile()) return full;
    if (st.isDirectory()) {
      const idx = path.join(full, 'index.html');
      if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return idx;
    }
  }
  return null;
}

function startServer() {
  const indexFile = path.join(distDir, 'index.html');
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    const p = url.pathname;
    let file = null;
    if (p.startsWith('/vendor/geogebra/')) {
      file = resolveStatic(vendorRoot, p); // vendorRoot/vendor/geogebra/...
    } else {
      file = resolveStatic(distDir, p);
      const accept = req.headers.accept || '';
      if (!file && (p === '/' || !path.extname(p) || accept.includes('text/html'))) file = indexFile;
    }
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (p === '/sw.js' || p === '/' || p === '/index.html' || p === '/version.json' || p.endsWith('/')) {
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function httpGet(base, pathname) {
  const res = await fetch(base + pathname, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function mapLimit(items, limit, fn) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function loadPlaywright() {
  const candidates = ['playwright', path.join(HOME_DIR, 'node_modules', 'playwright')];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* try next */
    }
  }
  throw new Error('未找到 playwright（请在项目或 HOME 的 node_modules 安装 playwright）');
}

async function main() {
  // 1) 静态文件基线
  const versionFile = JSON.parse(fs.readFileSync(path.join(distDir, 'version.json'), 'utf8'));
  if (versionFile.ggbVersion !== advertisedVersion) {
    fail(`version.json 中 ggbVersion=${versionFile.ggbVersion} 与期望 ${advertisedVersion} 不一致`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons || []) {
    const iconFile = path.join(distDir, icon.src.replace(/^\//, ''));
    if (!fs.existsSync(iconFile)) fail(`manifest 引用的图标不存在：${icon.src}`);
  }

  const { server, base } = await startServer();
  let browser;
  try {
    const home = await httpGet(base, '/');
    if (home.status !== 200 || !home.text.includes('GeoGebra')) fail(`首页异常：HTTP ${home.status}`);
    if (!home.text.includes('class="app-card"')) fail('应用选择页缺少应用卡片');
    if (home.text.includes('__GGB_VERSION__')) fail('首页仍有未替换的版本占位符');
    const mani = await httpGet(base, '/manifest.webmanifest');
    if (mani.status !== 200) fail(`manifest HTTP ${mani.status}`);
    if (!mani.headers.get('content-type')?.includes('manifest+json')) {
      fail(`manifest Content-Type 异常：${mani.headers.get('content-type')}`);
    }
    JSON.parse(mani.text);
    const ver = await httpGet(base, '/version.json');
    if (ver.status !== 200 || JSON.parse(ver.text).ggbVersion !== advertisedVersion) fail('version.json 检查失败');
    const deploy = await httpGet(base, `/vendor/geogebra/${advertisedVersion}/deployggb.js`);
    if (deploy.status !== 200 || !deploy.text.includes('GGBApplet')) fail('deployggb.js 检查失败');
    for (const app of apps) {
      const pageRes = await httpGet(base, `/${app.id}/`);
      if (pageRes.status !== 200) fail(`应用页 /${app.id}/ HTTP ${pageRes.status}`);
      if (!pageRes.text.includes(`data-param-appname="${app.id}"`) || !pageRes.text.includes('data-param-app="true"')) {
        fail(`应用页 /${app.id}/ 未按官网方式写入 appname/app 参数`);
      }
      if (pageRes.text.includes('setSize') || pageRes.text.includes('visualViewport') || pageRes.text.includes('resize')) {
        fail(`应用页 /${app.id}/ 不应包含自定义尺寸/键盘处理`);
      }
      if (pageRes.text.includes('app-bar') || pageRes.text.includes('library')) {
        fail(`应用页 /${app.id}/ 含有不应注入的自定义 UI`);
      }
    }
    log(`静态基线通过（GeoGebra ${advertisedVersion}，${apps.length} 个应用独立页面）`);

    const READY_TIMEOUT = Number(process.env.SMOKE_READY_TIMEOUT || 60000);
    const { chromium } = loadPlaywright();
    const executablePath = fs.existsSync('/usr/bin/microsoft-edge') ? '/usr/bin/microsoft-edge' : undefined;
    log('启动无头浏览器…');
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    log('浏览器已启动');

    // 1.5) 应用选择页检查
    {
      const launchCtx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const lp = await launchCtx.newPage();
      try {
        const errs = [];
        lp.on('pageerror', (e) => errs.push(e.message));
        await lp.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await lp.waitForSelector('.app-card', { timeout: 10000 });
        const cards = await lp.$$eval('.app-card', (nodes) => nodes.map((n) => ({ href: n.getAttribute('href'), app: n.dataset.app })));
        if (cards.length !== apps.length) fail(`应用选择页卡片数量 ${cards.length}，期望 ${apps.length}`);
        for (const app of apps) {
          if (!cards.some((c) => c.app === app.id && c.href === `/${app.id}/`)) fail(`应用选择页缺少 ${app.id} 或链接不对`);
        }
        if (errs.length) fail(`应用选择页错误：${errs.slice(0, 2).join(' | ')}`);
        log(`应用选择页检查通过（${cards.length} 个应用入口）`);
      } finally {
        await launchCtx.close().catch(() => {});
      }
    }

    // 2) 全 app 页面加载检查
    const appsToTest = args.quick ? apps.filter((a) => ['classic', 'graphing', 'geometry', '3d', 'cas'].includes(a.id)) : apps;
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const appErrors = [];
    await mapLimit(appsToTest, 2, async (app) => {
      const page = await ctx.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      const failed = [];
      const external = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text());
      });
      page.on('requestfailed', (r) => failed.push(`${r.url()} (${r.failure()?.errorText})`));
      page.on('request', (r) => {
        const u = r.url();
        if (!u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
      });
      try {
        // 线上域名下 GWT 走主页面 fetch 加载主脚本；127.0.0.1 默认走隐藏 iframe（绕过 SW），
        // 冒烟统一附加 GeoGebraDebug=false，强制走线上相同的 fetch 路径。
        await page.goto(`${base}/${app.id}/?GeoGebraDebug=false`, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(15000, READY_TIMEOUT),
        });
        await page.waitForFunction(
          () =>
            window.ggbApplet &&
            typeof window.ggbApplet.evalCommand === 'function' &&
            typeof window.ggbApplet.getBase64 === 'function',
          null,
          { timeout: READY_TIMEOUT },
        );
        await page.waitForTimeout(500);
        const result = await page.evaluate(() => {
          window.ggbApplet.evalCommand('smoke_a=1+1');
          return {
            value: window.ggbApplet.getValue('smoke_a'),
            b64len: (window.ggbApplet.getBase64() || '').length,
            title: document.title,
          };
        });
        if (result.value !== 2) throw new Error(`evalCommand 结果异常：${JSON.stringify(result)}`);
        if (!result.b64len) throw new Error('getBase64 返回为空');
        if (external.length) throw new Error(`出现外网请求：${external.slice(0, 5).join(', ')}`);
        if (pageErrors.length) throw new Error(`页面错误：${pageErrors.slice(0, 3).join(' | ')}`);
        if (consoleErrors.length) log(`  [warn] ${app.id} console error: ${consoleErrors.slice(0, 2).join(' | ')}`);
        log(`  ✓ app ${app.id}（${app.label}）加载正常 b64=${result.b64len}`);
      } catch (err) {
        const msg = `${app.id}: ${err.message.split('\n')[0]}${failed.length ? ` failed=${failed.slice(0, 2).join(',')}` : ''}`;
        log(`  ✗ ${msg}`);
        appErrors.push(msg);
      } finally {
        await page.close().catch(() => {});
      }
    });
    await ctx.close();
    if (appErrors.length) fail(`部分 app 冒烟失败：\n  ${appErrors.join('\n  ')}`);
    log(`全部 app 加载检查通过（${appsToTest.length} 个）`);

    // 2.5) 全窗口铺满 + 窗口最大化/缩放跟随（GeoGebra 原生行为，无自定义 resize）
    {
      const vpCtx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const vpPage = await vpCtx.newPage();
      try {
        await vpPage.goto(`${base}/suite/?GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await vpPage.waitForFunction(
          () => window.ggbApplet && typeof window.ggbApplet.evalCommand === 'function',
          null,
          { timeout: READY_TIMEOUT },
        );
        const measure = () =>
          vpPage.evaluate(() => {
            const frame = document.querySelector('.GeoGebraFrame');
            const r = frame.getBoundingClientRect();
            return {
              win: [Math.round(innerWidth), Math.round(innerHeight)],
              frame: [Math.round(r.width), Math.round(r.height)],
              border: getComputedStyle(frame).borderTopWidth,
            };
          });
        await vpPage.waitForTimeout(500);
        const m1 = await measure();
        if (Math.abs(m1.frame[0] - m1.win[0]) > 2 || Math.abs(m1.frame[1] - m1.win[1]) > 2) {
          fail(`应用未铺满视口：${JSON.stringify(m1)}`);
        }
        if (m1.border !== '0px') fail(`应用仍有边框：${JSON.stringify(m1)}`);
        await vpPage.setViewportSize({ width: 1500, height: 950 });
        await vpPage.waitForTimeout(700);
        const m2 = await measure();
        if (Math.abs(m2.frame[0] - 1500) > 2 || Math.abs(m2.frame[1] - 950) > 2) {
          fail(`窗口放大后未跟随：${JSON.stringify(m2)}`);
        }
        await vpPage.setViewportSize({ width: 390, height: 460 });
        await vpPage.waitForTimeout(700);
        const m3 = await measure();
        if (Math.abs(m3.frame[0] - 390) > 2 || Math.abs(m3.frame[1] - 460) > 2) {
          fail(`窗口缩小时未跟随：${JSON.stringify(m3)}`);
        }
        const val = await vpPage.evaluate(() => {
          window.ggbApplet.evalCommand('vp_a=6*7');
          return window.ggbApplet.getValue('vp_a');
        });
        if (val !== 42) fail(`缩放后计算异常：${val}`);
        log(`视口铺满/缩放检查通过（${m1.frame.join('x')} → ${m2.frame.join('x')} → ${m3.frame.join('x')}，无边框）`);
      } finally {
        await vpCtx.close().catch(() => {});
      }
    }

    // 3) PWA 离线检查
    {
      const offlineCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
      const page = await offlineCtx.newPage();
      const offErrors = [];
      const offConsole = [];
      const offFailed = [];
      page.on('pageerror', (e) => offErrors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') offConsole.push(m.text());
      });
      page.on('requestfailed', (r) => offFailed.push(`${r.url()} (${r.failure()?.errorText})`));
      const ready = () =>
        page.waitForFunction(
          () => window.ggbApplet && typeof window.ggbApplet.evalCommand === 'function',
          null,
          { timeout: READY_TIMEOUT },
        );
      try {
        log('  离线检查：首次在线加载');
        await page.goto(`${base}/graphing/?GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await ready();
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
        });
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
        await page.waitForTimeout(1200);
        log('  离线检查：刷新进入受控');
        await page.reload({ waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await ready();
        await page.waitForTimeout(800);
        const cacheEntries = await page.evaluate(async () => {
          const keys = await caches.keys();
          let n = 0;
          for (const k of keys) n += (await (await caches.open(k)).keys()).length;
          return { keys, n };
        });
        if (!cacheEntries.n) fail('SW 缓存为空');
        log(`  离线检查：缓存 ${cacheEntries.n} 项，切换断网并刷新`);
        await offlineCtx.setOffline(true);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await ready();
        const offlineOk = await page.evaluate(() => {
          window.ggbApplet.evalCommand('smoke_b=2+3');
          return { value: window.ggbApplet.getValue('smoke_b'), controlled: !!navigator.serviceWorker.controller };
        });
        await offlineCtx.setOffline(false);
        if (offlineOk.value !== 5) fail(`离线计算异常：${JSON.stringify(offlineOk)}`);
        if (!offlineOk.controlled) fail('离线页面未被 SW 控制');
        if (offErrors.length) fail(`离线页面错误：${offErrors.slice(0, 2).join(' | ')}`);
        if (offConsole.length) log(`  [warn] 离线 console error: ${offConsole.slice(0, 3).join(' | ')}`);
        log(`PWA 离线检查通过（缓存 ${cacheEntries.n} 项，离线可加载并计算）`);
      } catch (err) {
        let stateInfo = '';
        try {
          stateInfo = await Promise.race([
            page.evaluate(() => ({
              hasApplet: !!window.ggbApplet,
              controller: !!navigator.serviceWorker?.controller,
              online: navigator.onLine,
            })),
            new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000)),
          ]);
        } catch {}
        console.error(
          '[smoke] 离线检查失败现场：',
          JSON.stringify({ stateInfo, offErrors, offConsole: offConsole.slice(0, 5), offFailed: offFailed.slice(-10) }),
        );
        throw err;
      } finally {
        await offlineCtx.close().catch(() => {});
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
  log('全部冒烟测试通过');
}

main().catch((err) => {
  console.error(`[smoke] 失败：${err.message}`);
  process.exit(1);
});
