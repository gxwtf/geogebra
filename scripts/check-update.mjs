#!/usr/bin/env node
// 检查上游 GeoGebra Math Apps Bundle 是否有新版本（只检查，不下载、不部署）。
// 用法：node scripts/check-update.mjs [--json] [--exit-code]
import {
  resolveLatestVersion,
  getCurrentRelease,
  compareVersions,
  holdsUpdate,
  readState,
  nowIso,
} from './lib/common.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') args.json = true;
    else if (argv[i] === '--exit-code') args.exitCode = true;
    else if (argv[i] === '--help' || argv[i] === '-h') args.help = true;
    else throw new Error(`未知参数：${argv[i]}`);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法: node scripts/check-update.mjs [--json] [--exit-code]');
  process.exit(0);
}

async function main() {
  const current = getCurrentRelease();
  const state = readState();
  const latest = await resolveLatestVersion();
  const updateAvailable =
    !current || compareVersions(latest.version, current.ggbVersion) > 0;
  const held = holdsUpdate();
  const result = {
    checkedAt: nowIso(),
    currentVersion: current?.ggbVersion || null,
    currentRelease: current?.releaseName || null,
    latestVersion: latest.version,
    latestUrl: latest.url,
    updateAvailable,
    held,
    lastCheck: state.lastCheck || null,
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`当前线上版本：${result.currentVersion || '（尚未部署）'}${result.currentRelease ? `（${result.currentRelease}）` : ''}`);
    console.log(`上游最新版本：${result.latestVersion}`);
    console.log(`下载地址：${result.latestUrl}`);
    let status;
    if (held) status = '已暂停自动更新（项目根目录存在 HOLD 文件）';
    else if (updateAvailable) status = result.currentVersion ? '有更新可用' : '尚未部署，可执行更新';
    else status = '已是最新版本';
    console.log(`状态：${status}`);
  }
  if (args.exitCode && updateAvailable) process.exit(10);
}

main().catch((err) => {
  console.error(`检查更新失败：${err.message}`);
  process.exit(1);
});
