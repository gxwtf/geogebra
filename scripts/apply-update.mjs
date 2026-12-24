#!/usr/bin/env node
// 自动追更新：下载上游 bundle → 解压校验 → 构建 → 冒烟 → 原子切换 → 保留 3 版 / 失败回滚。
// 由 scripts/apply-update.sh 通过 flock 串行调用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  PROJECT_ROOT,
  SCRIPTS_DIR,
  VENDOR_ROOT,
  VENDOR_KEEP_PATHS,
  DOWNLOAD_DIR,
  STAGING_DIR,
  RELEASES_DIR,
  CURRENT_LINK,
  SITE_DOMAIN,
  DEFAULT_KEEP,
  resolveLatestVersion,
  bundleUrlForVersion,
  compareVersions,
  getCurrentRelease,
  holdsUpdate,
  readState,
  writeState,
  writeLatestFile,
  vendorDirFor,
  vendorLooksValid,
  listReleases,
  listVendorVersions,
  ensureDir,
  localTs,
  nowIso,
  appendLog,
  appendDeployLog,
} from './lib/common.mjs';

function parseArgs(argv) {
  const args = { keep: DEFAULT_KEEP, force: false, liveCheck: true, rollback: undefined, version: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version') args.version = argv[++i];
    else if (a === '--force') args.force = true;
    else if (a === '--no-live-check') args.liveCheck = false;
    else if (a === '--keep') args.keep = Math.max(1, Number(argv[++i]) || DEFAULT_KEEP);
    else if (a === '--rollback') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args.rollback = next;
        i++;
      } else {
        args.rollback = '';
      }
    } else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：
  node scripts/apply-update.mjs [--version <ver>] [--force] [--keep 3] [--no-live-check]
  node scripts/apply-update.mjs --rollback [releaseName] [--no-live-check]`);
  process.exit(0);
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  appendLog(msg);
  console.log(line);
}

function run(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, { encoding: 'utf8', ...opts });
  if (res.error) throw new Error(`执行 ${cmd} 失败：${res.error.message}`);
  if (res.status !== 0) {
    const out = `${res.stderr || ''}\n${res.stdout || ''}`.trim().slice(-1200);
    throw new Error(`${cmd} ${cmdArgs.join(' ')} 退出码 ${res.status}${out ? `：${out}` : ''}`);
  }
  return res;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function downloadTo(url, dest) {
  ensureDir(path.dirname(dest));
  const tmp = `${dest}.part.${process.pid}`;
  fs.rmSync(tmp, { force: true });
  let res;
  try {
    res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300000) });
  } catch (err) {
    throw new Error(`下载失败：${err.message}`);
  }
  if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status} ${url}`);
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    const size = fs.statSync(tmp).size;
    if (size < 10 * 1024 * 1024) throw new Error(`下载文件异常偏小（${size} 字节）`);
    fs.renameSync(tmp, dest);
    return { size, sha256: sha256File(dest) };
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

async function ensureZip(version, url) {
  ensureDir(DOWNLOAD_DIR);
  const zipPath = path.join(DOWNLOAD_DIR, `geogebra-math-apps-bundle-${version}.zip`);
  if (fs.existsSync(zipPath)) {
    try {
      run('unzip', ['-tq', zipPath]);
      const sha = sha256File(zipPath);
      const size = fs.statSync(zipPath).size;
      log(`复用已下载安装包：${path.basename(zipPath)}（${(size / 1024 / 1024).toFixed(1)} MB，sha256=${sha.slice(0, 16)}…）`);
      return { zipPath, sha256: sha, size, cached: true };
    } catch {
      log('缓存安装包损坏，重新下载');
      fs.rmSync(zipPath, { force: true });
    }
  }
  log(`下载上游安装包：${url}`);
  const dl = await downloadTo(url, zipPath);
  run('unzip', ['-tq', zipPath]);
  log(`下载完成：${(dl.size / 1024 / 1024).toFixed(1)} MB，sha256=${dl.sha256}`);
  return { zipPath, sha256: dl.sha256, size: dl.size, cached: false };
}

function prepareVendor(version, zipPath) {
  const target = vendorDirFor(version);
  if (vendorLooksValid(version)) {
    log(`vendor/geogebra/${version} 已存在，直接复用`);
    return false;
  }
  ensureDir(VENDOR_ROOT);
  ensureDir(STAGING_DIR);
  const extractTmp = path.join(STAGING_DIR, `extract-${version}-${process.pid}`);
  const newDir = path.join(VENDOR_ROOT, `.new-${version}-${process.pid}`);
  fs.rmSync(extractTmp, { recursive: true, force: true });
  fs.rmSync(newDir, { recursive: true, force: true });
  ensureDir(extractTmp);
  try {
    run('unzip', ['-q', zipPath, ...VENDOR_KEEP_PATHS, '-d', extractTmp]);
    const src = path.join(extractTmp, 'GeoGebra');
    if (!fs.existsSync(path.join(src, 'deployggb.js'))) {
      throw new Error('上游包解压后缺少 GeoGebra/deployggb.js');
    }
    // 包根目录的 README.txt 一并保留（许可证说明）
    const rootReadme = path.join(extractTmp, 'README.txt');
    if (fs.existsSync(rootReadme)) fs.copyFileSync(rootReadme, path.join(src, 'README.txt'));
    const deployText = fs.readFileSync(path.join(src, 'deployggb.js'), 'utf8');
    if (!deployText.includes(version)) {
      log(`WARN deployggb.js 中未检测到版本号 ${version}，仍继续但请留意`);
    }
    fs.renameSync(src, newDir);
    run('chmod', ['-R', 'a+rX', newDir]);
    if (fs.existsSync(target)) {
      const oldDir = path.join(VENDOR_ROOT, `.old-${version}-${process.pid}`);
      fs.rmSync(oldDir, { recursive: true, force: true });
      fs.renameSync(target, oldDir);
      fs.renameSync(newDir, target);
      fs.rmSync(oldDir, { recursive: true, force: true });
    } else {
      fs.renameSync(newDir, target);
    }
    if (!vendorLooksValid(version)) throw new Error('解压后的 vendor 缺少 web3d/css 入口');
    log(`vendor 安装完成：vendor/geogebra/${version}`);
    return true;
  } finally {
    fs.rmSync(extractTmp, { recursive: true, force: true });
    fs.rmSync(newDir, { recursive: true, force: true });
  }
}

function buildRelease(version, releaseName) {
  ensureDir(RELEASES_DIR);
  const staging = path.join(RELEASES_DIR, `.staging-${releaseName}-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  ensureDir(staging);
  const distDir = path.join(staging, 'dist');
  run(process.execPath, [path.join(SCRIPTS_DIR, 'build.mjs'), '--out', distDir, '--version', version], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    env: { ...process.env, GGB_VERSION: version },
  });
  return { staging, distDir };
}

function runSmoke(distDir, version) {
  run(process.execPath, [path.join(SCRIPTS_DIR, 'smoke.mjs'), '--dist', distDir, '--vendor-root', PROJECT_ROOT, '--version', version], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
}

function switchCurrent(targetDir, previousDir = null) {
  ensureDir(RELEASES_DIR);
  const tmp = path.join(RELEASES_DIR, `.current.tmp-${process.pid}`);
  const oldTmp = path.join(RELEASES_DIR, `.current.old-${process.pid}`);
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(targetDir, tmp);
  if (previousDir) {
    // 备份旧链接，供 live-check 失败时恢复
    try {
      const oldTarget = fs.readlinkSync(CURRENT_LINK);
      fs.rmSync(oldTmp, { force: true });
      fs.symlinkSync(oldTarget, oldTmp);
    } catch {
      /* ignore */
    }
  }
  fs.renameSync(tmp, CURRENT_LINK);
  return { oldTmp };
}

function restorePrevious(previousDir, oldTmp) {
  if (previousDir) {
    switchCurrent(previousDir);
  } else {
    fs.rmSync(CURRENT_LINK, { force: true });
  }
  fs.rmSync(oldTmp, { force: true });
}

function curlLocal(url, extra = []) {
  return spawnSync(
    'curl',
    ['-sS', '--max-time', '15', '--resolve', `${SITE_DOMAIN}:443:127.0.0.1`, ...extra, url],
    { encoding: 'utf8' },
  );
}

function liveCheck(version) {
  const base = `https://${SITE_DOMAIN}`;
  const v = curlLocal(`${base}/version.json`);
  if (v.status !== 0) throw new Error(`访问 ${base}/version.json 失败：${(v.stderr || '').trim()}`);
  let info;
  try {
    info = JSON.parse(v.stdout);
  } catch {
    throw new Error(`线上 version.json 不是合法 JSON：${v.stdout.slice(0, 120)}`);
  }
  if (info.ggbVersion !== version) throw new Error(`线上版本为 ${info.ggbVersion}，期望 ${version}`);
  const home = curlLocal(`${base}/`);
  if (home.status !== 0 || !home.stdout.includes('GeoGebra')) {
    throw new Error(`首页校验失败（curl 退出码 ${home.status}）`);
  }
  const mani = curlLocal(`${base}/manifest.webmanifest`);
  if (mani.status !== 0) throw new Error('manifest 校验失败');
  try {
    JSON.parse(mani.stdout);
  } catch {
    throw new Error('线上 manifest 不是合法 JSON');
  }
  const asset = curlLocal(`${base}/vendor/geogebra/${version}/HTML5/5.0/web3d/web3d.nocache.js`, ['-o', '/dev/null', '-w', '%{http_code}']);
  if (asset.status !== 0 || asset.stdout.trim() !== '200') {
    throw new Error(`静态资源校验失败（HTTP ${asset.stdout.trim() || asset.status}）`);
  }
}

function cleanupOldReleases(keep) {
  const currentDir = fs.existsSync(CURRENT_LINK) ? fs.realpathSync(CURRENT_LINK) : null;
  const releases = listReleases();
  let kept = 0;
  for (const r of releases) {
    if (r.dir === currentDir) {
      kept++;
      continue;
    }
    if (kept < keep) {
      kept++;
      continue;
    }
    fs.rmSync(r.dir, { recursive: true, force: true });
    log(`清理旧版本目录：${r.name}`);
  }
}

function cleanupVendor() {
  const retained = listReleases();
  const referenced = new Set(retained.map((r) => r.ggbVersion));
  const cur = getCurrentRelease();
  if (cur?.ggbVersion) referenced.add(cur.ggbVersion);
  for (const v of listVendorVersions()) {
    if (!referenced.has(v.version)) {
      fs.rmSync(v.dir, { recursive: true, force: true });
      log(`清理未被引用的 vendor：${v.version}`);
    }
  }
}

function cleanupDownloads() {
  try {
    for (const name of fs.readdirSync(DOWNLOAD_DIR)) {
      if (name.endsWith('.zip') || name.includes('.part.')) {
        fs.rmSync(path.join(DOWNLOAD_DIR, name), { force: true });
      }
    }
  } catch {
    /* ignore */
  }
}

function cleanupStaleTemp(maxAgeMs = 3600 * 1000) {
  const now = Date.now();
  const sweep = (dir, match) => {
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!match(ent.name)) continue;
        const full = path.join(dir, ent.name);
        try {
          if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  };
  sweep(RELEASES_DIR, (n) => n.startsWith('.'));
  sweep(VENDOR_ROOT, (n) => n.startsWith('.'));
  sweep(STAGING_DIR, () => true);
}

function doRollback(releaseArg) {
  const current = getCurrentRelease();
  const releases = listReleases();
  let target = null;
  if (releaseArg) {
    target =
      releases.find((r) => r.name === releaseArg) ||
      releases.find((r) => r.name.endsWith(`-${releaseArg}`)) ||
      releases.find((r) => r.name.startsWith(`${releaseArg}-`));
    if (!target) throw new Error(`找不到版本：${releaseArg}。可用版本：${releases.map((r) => r.name).join(', ')}`);
  } else {
    target = releases.find((r) => !r.isCurrent && r.name !== current?.releaseName);
    if (!target) throw new Error('没有可回滚的上一个版本');
  }
  if (current && target.dir === current.releaseDir) {
    log(`当前已经是 ${target.name}，无需回滚`);
    return;
  }
  log(`回滚：${current?.releaseName || '无'} → ${target.name}（GeoGebra ${target.ggbVersion}）`);
  const previousDir = current?.releaseDir || null;
  const previousVersion = current?.ggbVersion || null;
  const { oldTmp } = switchCurrent(target.dir, previousDir);
  writeLatestFile(target.ggbVersion);
  if (args.liveCheck) {
    try {
      liveCheck(target.ggbVersion);
    } catch (err) {
      log(`回滚后的线上校验失败：${err.message}`);
      if (previousDir) {
        switchCurrent(previousDir);
        if (previousVersion) writeLatestFile(previousVersion);
        log(`已恢复到 ${current.releaseName}`);
      }
      fs.rmSync(oldTmp, { force: true });
      throw err;
    }
  }
  fs.rmSync(oldTmp, { force: true });
  appendDeployLog({
    ts: nowIso(),
    project: 'gxgeogebra',
    kind: 'rollback',
    status: 'succeeded',
    operator: 'manual',
    version: target.name,
    ggbVersion: target.ggbVersion,
    mode: 'static',
    rollback_from: current?.releaseName || 'none',
  });
  writeState({
    ...readState(),
    ggbVersion: target.ggbVersion,
    release: target.name,
    updatedAt: nowIso(),
    lastRollback: { at: nowIso(), release: target.name, ggbVersion: target.ggbVersion },
  });
  log(`回滚成功：${target.name}（GeoGebra ${target.ggbVersion}）`);
}

async function resolveTargetVersion() {
  if (args.version && args.version !== 'latest') {
    const version = args.version;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) throw new Error(`非法版本号：${version}`);
    const url = bundleUrlForVersion(version);
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!res || !res.ok) throw new Error(`指定版本不可用：${url}（HTTP ${res?.status ?? '网络错误'}）`);
    return { version, url: res.url || url };
  }
  return resolveLatestVersion();
}

async function main() {
  if (args.rollback !== undefined) {
    doRollback(args.rollback || null);
    return;
  }
  if (holdsUpdate() && !args.force) {
    log('项目根目录存在 HOLD 文件，跳过自动更新');
    return;
  }

  const { version, url } = await resolveTargetVersion();
  const current = getCurrentRelease();
  const state = readState();

  if (!args.force && current && compareVersions(version, current.ggbVersion) <= 0) {
    writeState({ ...state, lastCheck: { at: nowIso(), current: current.ggbVersion, latest: version } });
    log(`无需更新：当前 ${current.ggbVersion}，上游最新 ${version}`);
    return;
  }

  log(`开始更新：${current?.ggbVersion || '（无）'} → ${version}${args.force ? '（--force 重建发布）' : ''}`);

  let staging = null;
  let releaseName = null;
  let zipInfo = null;
  let stage = 'start';
  try {
    stage = 'vendor';
    if (vendorLooksValid(version)) {
      log(`vendor/geogebra/${version} 已存在，直接复用（跳过下载）`);
      zipInfo = { zipPath: null, sha256: state.sha256 || '', size: 0, cached: true };
    } else {
      zipInfo = await ensureZip(version, url);
      prepareVendor(version, zipInfo.zipPath);
    }

    stage = 'build';
    releaseName = `${localTs()}-${version}`;
    const built = buildRelease(version, releaseName);
    staging = built.staging;
    const distDir = built.distDir;

    stage = 'smoke';
    log(`开始发布前冒烟（${releaseName}）`);
    runSmoke(distDir, version);
    log('发布前冒烟通过');

    stage = 'switch';
    let finalDir = path.join(RELEASES_DIR, releaseName);
    if (fs.existsSync(finalDir)) {
      releaseName = `${releaseName}-${process.pid}`;
      finalDir = path.join(RELEASES_DIR, releaseName);
    }
    fs.renameSync(staging, finalDir);
    staging = null;
    run('chmod', ['-R', 'a+rX', finalDir]);

    const previousDir = current?.releaseDir || null;
    const previousVersion = current?.ggbVersion || null;
    const { oldTmp } = switchCurrent(finalDir, previousDir);
    writeLatestFile(version);
    writeState({
      ...state,
      ggbVersion: version,
      release: releaseName,
      sha256: zipInfo.sha256,
      updatedAt: nowIso(),
      lastCheck: { at: nowIso(), current: version, latest: version },
    });

    if (args.liveCheck) {
      stage = 'live-check';
      try {
        liveCheck(version);
        fs.rmSync(oldTmp, { force: true });
        log(`线上校验通过：https://${SITE_DOMAIN}/`);
      } catch (err) {
        log(`线上校验失败：${err.message}`);
        if (previousDir) {
          log(`自动回滚到 ${path.basename(previousDir)}（${previousVersion}）`);
          restorePrevious(previousDir, oldTmp);
          if (previousVersion) writeLatestFile(previousVersion);
          writeState({
            ...readState(),
            ggbVersion: previousVersion,
            release: path.basename(previousDir),
            updatedAt: nowIso(),
            lastRollback: { at: nowIso(), release: path.basename(previousDir), ggbVersion: previousVersion, reason: err.message },
          });
          appendDeployLog({
            ts: nowIso(),
            project: 'gxgeogebra',
            kind: 'auto-update',
            status: 'rolled_back',
            operator: 'systemd/gxgeogebra-update',
            version: releaseName,
            ggbVersion: version,
            previous: path.basename(previousDir),
            error: err.message,
            mode: 'static',
          });
        } else {
          log('没有上一个版本可回滚，撤销 current 软链（保留失败目录供排查）');
          fs.rmSync(CURRENT_LINK, { force: true });
          fs.rmSync(oldTmp, { force: true });
        }
        throw err;
      }
    } else {
      log('已跳过线上校验（--no-live-check）');
      fs.rmSync(oldTmp, { force: true });
    }
    writeLatestFile(version); // 确保指向当前线上版本

    appendDeployLog({
      ts: nowIso(),
      project: 'gxgeogebra',
      kind: 'auto-update',
      status: 'succeeded',
      operator: 'systemd/gxgeogebra-update',
      version: releaseName,
      ggbVersion: version,
      sha: (zipInfo.sha256 || '').slice(0, 12),
      mode: 'static',
      rollback_from: current?.releaseName || 'none',
    });
    log(`更新成功：${releaseName}（GeoGebra ${version}）`);

    stage = 'cleanup';
    try {
      cleanupOldReleases(args.keep);
      cleanupVendor();
      cleanupDownloads();
      cleanupStaleTemp();
    } catch (err) {
      log(`WARN 清理旧版本时出错（不影响线上）：${err.message}`);
    }
  } catch (err) {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    appendDeployLog({
      ts: nowIso(),
      project: 'gxgeogebra',
      kind: 'auto-update',
      status: 'failed',
      operator: 'systemd/gxgeogebra-update',
      version: releaseName || null,
      ggbVersion: version,
      stage,
      error: err.message,
      mode: 'static',
    });
    log(`更新失败（阶段：${stage}）：${err.message}`);
    throw err;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
