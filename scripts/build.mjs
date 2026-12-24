#!/usr/bin/env node
// 构建静态站：生成应用选择页、每个应用独立页面、Service Worker 与 version.json。
// 用法：node scripts/build.mjs [--out dist] [--version 5.4.940.0]
import fs from 'node:fs';
import path from 'node:path';
import {
  SITE_DIR,
  shellHash,
  readLatestFile,
  readApps,
  vendorLooksValid,
  vendorDirFor,
  ensureDir,
} from './lib/common.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--version') args.version = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') args.help = true;
    else throw new Error(`未知参数：${argv[i]}`);
  }
  return args;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderAppCard(app) {
  const iconBase = app.icon || 'geogebra';
  return `<a class="app-card" href="/${encodeURIComponent(app.id)}/" data-app="${escapeHtml(app.id)}" aria-label="打开 ${escapeHtml(app.label)}">
  <div class="app-card-top">
    <img class="app-icon" src="/icons/${escapeHtml(iconBase)}-192.png" alt="" width="46" height="46" loading="lazy">
    <h2>${escapeHtml(app.label)}</h2>
  </div>
  <p class="app-card-desc">${escapeHtml(app.desc || '')}</p>
  <span class="app-card-go">打开</span>
</a>`;
}

function replaceAllPlaceholders(text, version, cacheName) {
  return text
    .replaceAll('__GGB_VERSION__', version)
    .replaceAll('__CACHE_NAME__', cacheName);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法: node scripts/build.mjs [--out dist] [--version 5.4.940.0]');
  process.exit(0);
}

const outDir = path.resolve(process.cwd(), args.out || 'dist');
const version = args.version || process.env.GGB_VERSION || readLatestFile();

if (!version || !/^\d+\.\d+\.\d+\.\d+$/.test(version)) {
  console.error('构建失败：没有可用的 GeoGebra 版本（请先运行 scripts/apply-update.sh，或通过 --version 指定）');
  process.exit(1);
}
if (!vendorLooksValid(version)) {
  console.error(`构建失败：vendor/geogebra/${version} 不存在或不完整（先下载上游 bundle）`);
  process.exit(1);
}

const apps = readApps();
for (const app of apps) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(app.id)) {
    console.error(`构建失败：非法 app id ${app.id}`);
    process.exit(1);
  }
}
const appPaths = apps.map((a) => `/${a.id}/`);

const sh = shellHash(SITE_DIR, version);
const cacheName = `gxgeogebra-${version}-${sh}`;

fs.rmSync(outDir, { recursive: true, force: true });
ensureDir(outDir);
ensureDir(path.join(outDir, 'icons'));

// 静态资源
for (const name of ['styles.css', 'manifest.webmanifest']) {
  fs.copyFileSync(path.join(SITE_DIR, name), path.join(outDir, name));
}
function copyIcons(srcDir, dstDir, rel = '') {
  ensureDir(dstDir);
  for (const name of fs.readdirSync(srcDir).sort()) {
    const src = path.join(srcDir, name);
    const relPath = rel ? `${rel}/${name}` : name;
    if (fs.statSync(src).isDirectory()) copyIcons(src, path.join(dstDir, name), relPath);
    else if (name.endsWith('.md')) continue;
    else fs.copyFileSync(src, path.join(dstDir, name));
  }
}
function listIcons(rel = '') {
  const out = [];
  const dir = path.join(SITE_DIR, 'icons', rel);
  for (const name of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relPath = rel ? `${rel}/${name.name}` : name.name;
    if (name.isDirectory()) out.push(...listIcons(relPath));
    else if (!name.name.endsWith('.md')) out.push(`/icons/${relPath}`);
  }
  return out;
}
copyIcons(path.join(SITE_DIR, 'icons'), path.join(outDir, 'icons'));
const iconPaths = listIcons();
for (const app of apps) {
  for (const suffix of ['-192.png', '-512.png', '.ico']) {
    const p = path.join(outDir, 'icons', `${app.icon || 'geogebra'}${suffix}`);
    if (!fs.existsSync(p)) {
      console.error(`构建失败：缺少图标 ${p}`);
      process.exit(1);
    }
  }
}
if (!fs.existsSync(path.join(outDir, 'icons', 'geogebra-192.png')) || !fs.existsSync(path.join(outDir, 'icons', 'geogebra-512.png'))) {
  console.error('构建失败：缺少 PWA 主图标 geogebra-192.png / geogebra-512.png');
  process.exit(1);
}
if (fs.existsSync(vendorDirFor(version) + '/README.txt')) {
  fs.copyFileSync(vendorDirFor(version) + '/README.txt', path.join(outDir, 'geogebra-README.txt'));
}

// 应用选择页
let launcher = fs.readFileSync(path.join(SITE_DIR, 'launcher-template.html'), 'utf8');
launcher = replaceAllPlaceholders(launcher, version, cacheName)
  .replaceAll('__APP_CARDS__', apps.map(renderAppCard).join('\n'))
  .replaceAll('__APP_IDS_JSON__', JSON.stringify(apps.map((a) => a.id)));
fs.writeFileSync(path.join(outDir, 'index.html'), launcher);

// 每个应用独立页面（只注入 GeoGebra，不含任何自定义 UI）
const appTemplate = fs.readFileSync(path.join(SITE_DIR, 'app-template.html'), 'utf8');
for (const app of apps) {
  const dir = path.join(outDir, app.id);
  ensureDir(dir);
  const iconBase = app.icon || 'geogebra';
  const html = replaceAllPlaceholders(appTemplate, version, cacheName)
    .replaceAll('__APP_ID__', app.id)
    .replaceAll('__APP_LABEL__', escapeHtml(app.label))
    .replaceAll('__APP_ICON_ICO__', `/icons/${iconBase}.ico`)
    .replaceAll('__APP_ICON_192__', `/icons/${iconBase}-192.png`);
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

// Service Worker
let sw = fs.readFileSync(path.join(SITE_DIR, 'sw.js'), 'utf8');
sw = replaceAllPlaceholders(sw, version, cacheName)
  .replaceAll('__APP_PATHS__', JSON.stringify(appPaths))
  .replaceAll('__ICON_PATHS__', JSON.stringify(iconPaths));
fs.writeFileSync(path.join(outDir, 'sw.js'), sw);

const info = {
  ggbVersion: version,
  shellHash: sh,
  cacheName,
  builtAt: new Date().toISOString(),
  site: process.env.GXGEOGRA_SITE_URL || 'https://ggb.gxwtf.cn',
  apps: apps.map((a) => a.id),
};
fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(info, null, 2) + '\n');

// 校验输出与占位符替换
const required = ['index.html', 'styles.css', 'sw.js', 'manifest.webmanifest', 'version.json'];
for (const f of required) {
  if (!fs.existsSync(path.join(outDir, f))) {
    console.error(`构建失败：缺少输出文件 ${f}`);
    process.exit(1);
  }
}
for (const app of apps) {
  const file = path.join(outDir, app.id, 'index.html');
  if (!fs.existsSync(file)) {
    console.error(`构建失败：缺少应用页面 ${app.id}/index.html`);
    process.exit(1);
  }
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(`data-param-appname="${app.id}"`)) {
    console.error(`构建失败：${app.id} 页面未写入 appname`);
    process.exit(1);
  }
}
for (const f of ['index.html', 'sw.js']) {
  const text = fs.readFileSync(path.join(outDir, f), 'utf8');
  if (text.includes('__GGB_VERSION__') || text.includes('__CACHE_NAME__') || text.includes('__APP_') || text.includes('__ICON_')) {
    console.error(`构建失败：${f} 中仍有未替换的占位符`);
    process.exit(1);
  }
}

console.log(`构建完成：${outDir}（GeoGebra ${version}，壳 ${sh}，缓存 ${cacheName}，应用 ${apps.length} 个）`);
