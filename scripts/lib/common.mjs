// 公共常量与工具：被 check-update / apply-update / build / smoke 共用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const SITE_DIR = path.join(PROJECT_ROOT, 'site');
export const SCRIPTS_DIR = path.join(PROJECT_ROOT, 'scripts');
export const VENDOR_ROOT = path.join(PROJECT_ROOT, 'vendor', 'geogebra');
export const LATEST_FILE = path.join(VENDOR_ROOT, 'LATEST');
export const CACHE_DIR = path.join(PROJECT_ROOT, '.cache');
export const DOWNLOAD_DIR = path.join(CACHE_DIR, 'downloads');
export const STAGING_DIR = path.join(CACHE_DIR, 'staging');
export const STATE_FILE = path.join(CACHE_DIR, 'state.json');
export const HOLD_FILE = path.join(PROJECT_ROOT, 'HOLD');
export const LOG_DIR = path.join(PROJECT_ROOT, 'logs');
export const UPDATE_LOG = path.join(LOG_DIR, 'update.log');
export const HOME_DIR = os.homedir();
export const DEPLOY_LOG = process.env.GXGEOGRA_DEPLOY_LOG || path.join(HOME_DIR, 'deploy-log.jsonl');

// gxdeploy static 模式约定：版本目录位于 ~/releases/<项目>，current 为软链。
export const RELEASES_DIR = process.env.GXGEOGRA_RELEASES_DIR || path.join(HOME_DIR, 'releases', 'gxgeogebra');
export const CURRENT_LINK = path.join(RELEASES_DIR, 'current');

export const BUNDLE_PACKAGE_URL = 'https://download.geogebra.org/package/geogebra-math-apps-bundle';
export const BUNDLE_VERSION_URL_RE = /geogebra-math-apps-bundle-(\d+)-(\d+)-(\d+)-(\d+)\.zip$/;

// 上游 zip 内我们实际需要的目录：web3d 承载所有应用，css 与它同级。
export const VENDOR_KEEP_PATHS = [
  'GeoGebra/deployggb.js',
  'README.txt',
  'GeoGebra/HTML5/5.0/web3d/*',
  'GeoGebra/HTML5/5.0/css/*',
];

export const DEFAULT_KEEP = 3;
export const SITE_DOMAIN = process.env.GXGEOGRA_SITE_DOMAIN || 'ggb.gxwtf.cn';
export const SITE_URL = `https://${SITE_DOMAIN}`;

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function localTs(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function appendLog(line) {
  ensureDir(LOG_DIR);
  fs.appendFileSync(UPDATE_LOG, `[${new Date().toISOString()}] ${line}\n`);
}

export function appendDeployLog(obj) {
  try {
    fs.appendFileSync(DEPLOY_LOG, JSON.stringify(obj) + '\n');
  } catch (e) {
    appendLog(`WARN 无法写入 deploy-log: ${e.message}`);
  }
}

export function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function writeState(state) {
  ensureDir(CACHE_DIR);
  const tmp = `${STATE_FILE}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, STATE_FILE);
}

export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((x) => Number(x) || 0);
  const pb = String(b || '0').split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function parseVersionFromUrl(url) {
  const m = String(url || '').match(BUNDLE_VERSION_URL_RE);
  if (!m) return null;
  return `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
}

export function bundleUrlForVersion(version) {
  const parts = String(version).split('.').map((x) => Number(x));
  if (parts.length !== 4 || parts.some((x) => !Number.isInteger(x) || x < 0)) {
    throw new Error(`非法 GeoGebra 版本号：${version}`);
  }
  return `https://download.geogebra.org/installers/5.4/geogebra-math-apps-bundle-${parts.join('-')}.zip`;
}

export async function resolveLatestVersion() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    let res = await fetch(BUNDLE_PACKAGE_URL, { method: 'HEAD', redirect: 'follow', signal: ctrl.signal });
    let version = parseVersionFromUrl(res.url);
    if (!res.ok || !version) {
      // 有的 CDN 对 HEAD 行为不同，退回 GET（只读响应头后取消）。
      const res2 = await fetch(BUNDLE_PACKAGE_URL, { method: 'GET', redirect: 'follow', signal: ctrl.signal });
      version = parseVersionFromUrl(res2.url);
      try { await res2.body?.cancel(); } catch {}
      if (!res2.ok || !version) {
        throw new Error(`无法解析最新 GeoGebra 版本（HTTP ${res2.status}，最终 URL：${res2.url}）`);
      }
    }
    return { version, url: res.url };
  } finally {
    clearTimeout(timer);
  }
}

export function getCurrentRelease() {
  try {
    if (!fs.existsSync(CURRENT_LINK)) return null;
    const target = fs.realpathSync(CURRENT_LINK);
    const versionFile = path.join(target, 'dist', 'version.json');
    if (!fs.existsSync(versionFile)) return null;
    const info = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
    return {
      releaseDir: target,
      releaseName: path.basename(target),
      distDir: path.join(target, 'dist'),
      ggbVersion: info.ggbVersion,
      shellHash: info.shellHash,
      cacheName: info.cacheName,
      builtAt: info.builtAt,
    };
  } catch {
    return null;
  }
}

export function holdsUpdate() {
  return fs.existsSync(HOLD_FILE);
}

export function readApps() {
  const file = path.join(SITE_DIR, 'apps.json');
  const apps = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(apps) || apps.length === 0) throw new Error('site/apps.json 为空');
  return apps;
}

export function shellHash(siteDir, ggbVersion) {
  const hash = crypto.createHash('sha256');
  hash.update(`ggb=${ggbVersion}\n`);
  const walk = (dir, rel = '') => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full, relPath);
      else {
        hash.update(`file:${relPath}\n`);
        hash.update(fs.readFileSync(full));
        hash.update('\n');
      }
    }
  };
  walk(siteDir);
  return hash.digest('hex').slice(0, 12);
}

export function listReleases() {
  if (!fs.existsSync(RELEASES_DIR)) return [];
  const current = fs.existsSync(CURRENT_LINK) ? fs.realpathSync(CURRENT_LINK) : null;
  return fs
    .readdirSync(RELEASES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => {
      const full = path.join(RELEASES_DIR, d.name);
      let info = null;
      try { info = JSON.parse(fs.readFileSync(path.join(full, 'dist', 'version.json'), 'utf8')); } catch {}
      const m = d.name.match(/^(\d{8}-\d{6})-(.+)$/);
      return {
        name: d.name,
        dir: full,
        ggbVersion: info?.ggbVersion || (m ? m[2] : 'unknown'),
        shellHash: info?.shellHash || null,
        builtAt: info?.builtAt || null,
        mtimeMs: fs.statSync(full).mtimeMs,
        isCurrent: current === full,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function listVendorVersions() {
  if (!fs.existsSync(VENDOR_ROOT)) return [];
  return fs
    .readdirSync(VENDOR_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(d.name))
    .map((d) => {
      const full = path.join(VENDOR_ROOT, d.name);
      return { version: d.name, dir: full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function writeLatestFile(version) {
  const tmp = `${LATEST_FILE}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${version}\n`);
  fs.renameSync(tmp, LATEST_FILE);
}

export function readLatestFile() {
  try {
    const v = fs.readFileSync(LATEST_FILE, 'utf8').trim();
    return /^\d+\.\d+\.\d+\.\d+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function vendorDirFor(version) {
  return path.join(VENDOR_ROOT, version);
}

export function vendorLooksValid(version) {
  const dir = vendorDirFor(version);
  return (
    fs.existsSync(path.join(dir, 'deployggb.js')) &&
    fs.existsSync(path.join(dir, 'HTML5/5.0/web3d/web3d.nocache.js')) &&
    fs.existsSync(path.join(dir, 'HTML5/5.0/css'))
  );
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
