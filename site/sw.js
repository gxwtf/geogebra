/* 广学 GeoGebra Service Worker（构建时替换 __CACHE_NAME__ / __GGB_VERSION__ / __APP_PATHS__）
 * 轻量离线策略：
 *  - 预缓存：应用选择页、各应用页面、manifest、图标、deployggb.js
 *  - 导航请求：网络优先，离线回退同路径缓存（应用页 / 选择页）
 *  - GeoGebra 版本化资源 /vendor/geogebra/...：缓存优先、运行时写入缓存（同 URL 并发去重）
 *  - Shell 静态文件：网络优先、离线回退缓存
 *  - 跨域请求（官网素材/账号等）：不拦截
 */
const CACHE_NAME = '__CACHE_NAME__';
const CACHE_PREFIX = 'gxgeogebra-';
const GGB_VERSION = '__GGB_VERSION__';
const APP_PATHS = __APP_PATHS__;
const SHELL_URLS = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  `/vendor/geogebra/${GGB_VERSION}/HTML5/5.0/web3d/js/properties_keys_zh-CN.js`,
  `/vendor/geogebra/${GGB_VERSION}/HTML5/5.0/web3d/web3d.nocache.js`,
  ...APP_PATHS,
];
const vendorInflight = new Map();

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(SHELL_URLS);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

function offlineResponse() {
  return new Response('离线状态下无法加载页面，请先联网打开一次。', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return; // 官网素材/账号等跨域请求直接放行
  if (url.pathname === '/sw.js' || url.pathname === '/version.json') return;

  // 导航请求：网络优先，离线回退到同路径缓存（各应用页面独立）
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const res = await fetch(req);
          if (res && res.ok) {
            const key = url.pathname.endsWith('/') || url.pathname === '/' ? url.pathname : url.pathname;
            event.waitUntil(cache.put(key, res.clone()).catch(() => {}));
          }
          return res;
        } catch {
          let hit = await cache.match(req, { ignoreSearch: true });
          if (!hit) {
            const p = url.pathname;
            hit = await cache.match(p.endsWith('/') ? p : p + '/') || await cache.match(p);
          }
          if (!hit) hit = await cache.match('/index.html');
          return hit || offlineResponse();
        }
      })(),
    );
    return;
  }

  // GeoGebra 版本化静态资源：缓存优先 + 运行时写入缓存（同一 URL 并发请求去重）
  if (url.pathname.startsWith('/vendor/geogebra/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(req);
        if (hit) return hit;
        const key = `${url.origin}${url.pathname}${url.search}`;
        let pending = vendorInflight.get(key);
        if (!pending) {
          pending = (async () => {
            const res = await fetch(req);
            if (res && res.ok) {
              await cache.put(req, res.clone()).catch((err) => {
                console.warn('[sw] cache.put failed', req.url, err);
              });
            }
            return res;
          })().finally(() => vendorInflight.delete(key));
          vendorInflight.set(key, pending);
        }
        const res = await pending;
        return res.clone();
      })(),
    );
    return;
  }

  // 壳静态文件：网络优先（保证壳更新），离线回退缓存
  if (SHELL_URLS.includes(url.pathname) || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const res = await fetch(req);
          if (res && res.ok) {
            event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
          }
          return res;
        } catch (err) {
          const hit = await cache.match(req, { ignoreSearch: true });
          if (hit) return hit;
          throw err;
        }
      })(),
    );
  }
});
