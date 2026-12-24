#!/usr/bin/env node
// 发布前冒烟：静态文件检查 + 全部 app 加载 + PWA 离线 + 本地作品库保存/恢复。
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
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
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
    if (p === '/sw.js' || p === '/' || p === '/index.html' || p === '/version.json') headers['Cache-Control'] = 'no-cache';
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
    log(`静态基线通过（GeoGebra ${advertisedVersion}）`);

    // 注意：在 127.0.0.1 下 GWT 走 <iframe> 里加载主脚本（不经过 SW）；线上域名走主页面 fetch。
    // 冒烟统一附加 GeoGebraDebug=false，强制走线上同样的 fetch 加载路径。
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

    // 1.5) 应用选择页检查（PWA 启动页）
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
          if (!cards.some((c) => c.app === app.id && c.href === `/?app=${app.id}`)) fail(`应用选择页缺少 ${app.id}`);
        }
        if (errs.length) fail(`应用选择页错误：${errs.slice(0, 2).join(' | ')}`);
        log(`应用选择页检查通过（${cards.length} 个应用入口）`);
      } finally {
        await launchCtx.close().catch(() => {});
      }
    }

    // 2) 全 app 加载检查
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
        await page.goto(`${base}/?app=${encodeURIComponent(app.id)}&GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: Math.max(15000, READY_TIMEOUT) });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
        await page.waitForTimeout(500);
        const result = await page.evaluate(() => {
          window.ggbApplet.evalCommand('smoke_a=1+1');
          return {
            value: window.ggbApplet.getValue('smoke_a'),
            b64len: (window.ggbApplet.getBase64() || '').length,
            hasSetBase64: typeof window.ggbApplet.setBase64 === 'function',
            hasNew: typeof window.ggbApplet.newConstruction === 'function' || typeof window.ggbApplet.reset === 'function',
            hasSetSize: typeof window.ggbApplet.setSize === 'function' || typeof window.ggbApplet.setWidth === 'function',
            title: document.title,
          };
        });
        if (result.value !== 2) throw new Error(`evalCommand 结果异常：${JSON.stringify(result)}`);
        if (!result.b64len) throw new Error('getBase64 返回为空');
        if (external.length) throw new Error(`出现外网请求：${external.slice(0, 5).join(', ')}`);
        if (pageErrors.length) throw new Error(`页面错误：${pageErrors.slice(0, 3).join(' | ')}`);
        // 某些 app 可能有一条非关键 console error；记录但不直接判死，输出到日志
        if (consoleErrors.length) {
          log(`  [warn] ${app.id} console error: ${consoleErrors.slice(0, 2).join(' | ')}`);
        }
        log(`  ✓ app ${app.id}（${app.label}）加载正常 b64=${result.b64len}`);
      } catch (err) {
        let loadingText = '';
        try {
          loadingText = await page.evaluate(() => document.querySelector('#loading')?.innerText || '');
        } catch {}
        const msg = `${app.id}: ${err.message.split('\n')[0]} ${loadingText ? `[${loadingText.replace(/\s+/g, ' ').trim()}]` : ''}${failed.length ? ` failed=${failed.slice(0, 2).join(',')}` : ''}`;
        log(`  ✗ ${msg}`);
        appErrors.push(msg);
      } finally {
        await page.close().catch(() => {});
      }
    });
    await ctx.close();
    if (appErrors.length) fail(`部分 app 冒烟失败：\n  ${appErrors.join('\n  ')}`);
    log(`全部 app 加载检查通过（${appsToTest.length} 个）`);

    // 3) PWA 离线检查
    {
      const offlineCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
      const page = await offlineCtx.newPage();
      const offErrors = [];
      const offConsole = [];
      const offFailed = [];
      let cacheEntries = null;
      page.on('pageerror', (e) => offErrors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') offConsole.push(m.text());
      });
      page.on('requestfailed', (r) => offFailed.push(`${r.url()} (${r.failure()?.errorText})`));
      try {
        log('  离线检查：首次在线加载');
        await page.goto(`${base}/?app=graphing&GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
        });
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
        await page.waitForTimeout(1200);
        log('  离线检查：刷新进入受控');
        await page.reload({ waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
        await page.waitForTimeout(800);
        cacheEntries = await page.evaluate(async () => {
          const keys = await caches.keys();
          let n = 0;
          const paths = [];
          for (const k of keys) {
            const reqs = await (await caches.open(k)).keys();
            n += reqs.length;
            for (const r of reqs) paths.push(new URL(r.url).pathname);
          }
          return { keys, n, paths: paths.sort() };
        });
        log(`  离线检查：缓存 ${cacheEntries.n} 项，切换断网并刷新`);
        // 模拟软键盘弹出导致的视口收缩：全屏容器高度应跟随，且 GeoGebra 仍可计算
        await page.setViewportSize({ width: 390, height: 460 });
        await page.waitForTimeout(500);
        const shrunk = await page.evaluate(() => {
          const stage = document.querySelector('#stage');
          window.ggbApplet.evalCommand('smoke_kb=4+5');
          return {
            innerH: Math.round(window.innerHeight),
            vvH: Math.round(window.visualViewport ? window.visualViewport.height : window.innerHeight),
            stageH: Math.round(stage.getBoundingClientRect().height),
            value: window.ggbApplet.getValue('smoke_kb'),
          };
        });
        if (shrunk.value !== 9) fail(`视口收缩后计算异常：${JSON.stringify(shrunk)}`);
        if (Math.abs(shrunk.stageH - shrunk.vvH) > 2) fail(`视口收缩后全屏容器高度未跟随：${JSON.stringify(shrunk)}`);
        await page.setViewportSize({ width: 1100, height: 800 });
        await page.waitForTimeout(400);
        if (!cacheEntries.n) fail('SW 缓存为空');
        await offlineCtx.setOffline(true);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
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
              ready: !!window.__gxGgbReady,
              hasApplet: !!window.ggbApplet,
              loading: document.querySelector('#loading')?.innerText || '',
              controller: !!navigator.serviceWorker?.controller,
              online: navigator.onLine,
            })),
            new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000)),
          ]);
        } catch {}
        console.error('[smoke] 离线检查失败现场：', JSON.stringify({ stateInfo, offErrors, offConsole: offConsole.slice(0, 5), offFailed: offFailed.slice(-10), cacheCount: cacheEntries?.n }));
        throw err;
      } finally {
        await offlineCtx.close().catch(() => {});
      }
    }

    // 4) 本地作品库检查
    {
      const libCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
      const page = await libCtx.newPage();
      const libErrors = [];
      page.on('pageerror', (e) => libErrors.push(e.message));
      try {
        await page.goto(`${base}/?app=classic&GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
        const apis = await page.evaluate(() => {
          window.ggbApplet.evalCommand('lib_a=7');
          return {
            newConstruction: typeof window.ggbApplet.newConstruction,
            reset: typeof window.ggbApplet.reset,
            setBase64: typeof window.ggbApplet.setBase64,
            getBase64: typeof window.ggbApplet.getBase64,
            setSize: typeof window.ggbApplet.setSize,
            setWidth: typeof window.ggbApplet.setWidth,
            setHeight: typeof window.ggbApplet.setHeight,
          };
        });
        log(`  作品库 API 类型：${JSON.stringify(apis)}`);
        await page.click('#btn-library');
        await page.waitForSelector('#library.is-open');
        await page.click('#btn-save');
        await page.waitForSelector('#name-dialog[open]');
        await page.fill('#work-name-input', '冒烟测试作品');
        await page.click('#name-form button[value="ok"]');
        await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('已保存'), null, { timeout: 10000 });
        await page.waitForTimeout(300);
        const saved = await page.evaluate(async () => {
          const dbs = await new Promise((resolve, reject) => {
            const r = indexedDB.open('gxgeogebra-library');
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          const works = await new Promise((resolve, reject) => {
            const r = dbs.transaction('works', 'readonly').objectStore('works').getAll();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          return works.map((w) => ({ id: w.id, name: w.name, app: w.app, b64len: (w.base64 || '').length }));
        });
        if (saved.length !== 1 || saved[0].name !== '冒烟测试作品' || !saved[0].b64len) {
          fail(`作品库保存异常：${JSON.stringify(saved)}`);
        }
        const workId = saved[0].id;
        await page.goto(`${base}/?app=classic&open=${encodeURIComponent(workId)}&GeoGebraDebug=false`, { waitUntil: 'domcontentloaded', timeout: READY_TIMEOUT });
        await page.waitForFunction(() => window.__gxGgbReady === true, null, { timeout: READY_TIMEOUT });
        await page.waitForTimeout(700);
        const restored = await page.evaluate(() => ({
          value: window.ggbApplet.getValue('lib_a'),
          info: document.querySelector('#current-info')?.textContent || '',
        }));
        if (restored.value !== 7 || !restored.info.includes('冒烟测试作品')) {
          fail(`作品恢复异常：${JSON.stringify(restored)}`);
        }
        if (libErrors.length) fail(`作品库页面错误：${libErrors.slice(0, 3).join(' | ')}`);
        log('本地作品库保存/恢复检查通过');
      } finally {
        await libCtx.close().catch(() => {});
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
