#!/usr/bin/env node
// 构建页面壳：把 site/ 复制到输出目录，注入 GeoGebra 版本号与 SW 缓存名，并生成 version.json。
// 用法：node scripts/build.mjs [--out dist] [--version 5.4.940.0]
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  SITE_DIR,
  shellHash,
  readLatestFile,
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
if (!fs.existsSync(path.join(SITE_DIR, 'index.html'))) {
  console.error(`构建失败：未找到 ${path.join(SITE_DIR, 'index.html')}`);
  process.exit(1);
}

const sh = shellHash(SITE_DIR, version);
const cacheName = `gxgeogebra-${version}-${sh}`;

fs.rmSync(outDir, { recursive: true, force: true });
ensureDir(outDir);

function copySite(srcDir, dstDir) {
  ensureDir(dstDir);
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    const dst = path.join(dstDir, name);
    const st = fs.statSync(src);
    if (st.isDirectory()) {
      copySite(src, dst);
      continue;
    }
    let data = fs.readFileSync(src);
    const ext = path.extname(name).toLowerCase();
    if (['.html', '.js', '.json', '.webmanifest', '.css', '.svg'].includes(ext)) {
      let text = data.toString('utf8');
      const replaced = text
        .replaceAll('__GGB_VERSION__', version)
        .replaceAll('__CACHE_NAME__', cacheName);
      if (replaced !== text) {
        data = Buffer.from(replaced, 'utf8');
      }
    }
    fs.writeFileSync(dst, data);
    fs.chmodSync(dst, 0o644);
  }
}

copySite(SITE_DIR, outDir);

// 附带上游 README（许可证说明）便于分发时保留
try {
  const readme = path.join(vendorDirFor(version), 'README.txt');
  if (fs.existsSync(readme)) fs.copyFileSync(readme, path.join(outDir, 'geogebra-README.txt'));
} catch {
  /* ignore */
}

const info = {
  ggbVersion: version,
  shellHash: sh,
  cacheName,
  builtAt: new Date().toISOString(),
  site: process.env.GXGEOGRA_SITE_URL || 'https://ggb.gxwtf.cn',
};
fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(info, null, 2) + '\n');

const required = ['index.html', 'app.js', 'styles.css', 'sw.js', 'manifest.webmanifest', 'apps.json', 'version.json'];
for (const f of required) {
  if (!fs.existsSync(path.join(outDir, f))) {
    console.error(`构建失败：缺少输出文件 ${f}`);
    process.exit(1);
  }
}
// 确认占位符已替换，避免把 __GGB_VERSION__ 带上线
for (const f of ['index.html', 'sw.js']) {
  const text = fs.readFileSync(path.join(outDir, f), 'utf8');
  if (text.includes('__GGB_VERSION__') || text.includes('__CACHE_NAME__')) {
    console.error(`构建失败：${f} 中仍有未替换的占位符`);
    process.exit(1);
  }
}

console.log(`构建完成：${outDir}（GeoGebra ${version}，壳 ${sh}，缓存 ${cacheName}）`);
