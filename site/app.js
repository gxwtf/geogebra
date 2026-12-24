/* 广学 GeoGebra PWA：应用选择页 + 全屏应用页 + 本地作品库 + Service Worker */
(() => {
  'use strict';

  const GGB_VERSION = window.GX_GGB_VERSION || '';
  const DB_NAME = 'gxgeogebra-library';
  const DB_VERSION = 1;
  const STORE = 'works';
  const FALLBACK_APPS = [
    { id: 'classic', label: '经典版', badge: '经', desc: '代数、几何、函数、表格、CAS、3D 一体化' },
    { id: 'graphing', label: '图形计算器', badge: '图', desc: '绘制函数与方程，分析图像与关键点' },
    { id: 'geometry', label: '几何', badge: '几', desc: '平面几何作图、测量与动态演示' },
    { id: '3d', label: '3D 计算器', badge: '3D', desc: '三维立体几何、曲面与空间作图' },
    { id: 'cas', label: 'CAS 计算器', badge: 'CAS', desc: '符号计算、求导、积分与方程求解' },
    { id: 'spreadsheet', label: '表格', badge: '表', desc: '电子表格、统计与数据分析' },
    { id: 'probability', label: '概率', badge: '概', desc: '概率分布、统计模拟与数据可视化' },
    { id: 'scientific', label: '科学计算器', badge: '科', desc: '科学计算、单位与函数计算' },
    { id: 'notes', label: '笔记', badge: '记', desc: '数学笔记、手写输入与图形混排' },
    { id: 'suite', label: '计算器套件', badge: '套', desc: '图形、几何、代数、表格、3D 多视图组合' },
  ];

  const $ = (sel) => document.querySelector(sel);
  const els = {
    launcher: $('#launcher'),
    appGrid: $('#app-grid'),
    btnLibraryHome: $('#btn-library-home'),
    btnInstall: $('#btn-install'),
    stage: $('#stage'),
    ggbElement: $('#ggb-element'),
    appBar: $('#app-bar'),
    btnHome: $('#btn-home'),
    btnLibrary: $('#btn-library'),
    btnFullscreen: $('#btn-fullscreen'),
    loading: $('#loading'),
    loadingTitle: $('#loading-title'),
    loadingSub: $('#loading-sub'),
    overlay: $('#overlay'),
    library: $('#library'),
    btnCloseLibrary: $('#btn-close-library'),
    drawerToolbar: $('#drawer-toolbar'),
    btnSave: $('#btn-save'),
    btnSaveAs: $('#btn-save-as'),
    btnNew: $('#btn-new'),
    fileImport: $('#file-import'),
    btnExportCurrent: $('#btn-export-current'),
    currentInfo: $('#current-info'),
    worksHint: $('#works-hint'),
    worksList: $('#works-list'),
    versionLabel: $('#version-label'),
    versionLabelHome: $('#version-label-home'),
    nameDialog: $('#name-dialog'),
    nameForm: $('#name-form'),
    nameDialogTitle: $('#name-dialog-title'),
    workNameInput: $('#work-name-input'),
    toast: $('#toast'),
  };

  let APPS = FALLBACK_APPS;
  let inAppMode = false;
  let appName = null;
  let swControllerReady = false;
  let appletReady = false;
  let pendingOpenWork = null;
  let currentWorkId = null;
  let currentWorkName = null;
  let dirty = false;
  let loadingWork = false;
  let works = [];
  let db = null;
  let dbError = null;
  let installPromptEvent = null;
  let toastTimer = null;
  let resizeTimer = null;

  const hadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);

  // 尽量早注册 SW；首访时等它接管页面后再注入 GeoGebra，这样首访加载的资源会直接进缓存。
  // 已被 SW 控制（例如离线重载）时立即放行，不等待可能失败的 register() 网络请求。
  const swReadyPromise = (async () => {
    if (!('serviceWorker' in navigator)) return false;
    if (navigator.serviceWorker.controller) {
      swControllerReady = true;
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
      return true;
    }
    try {
      const regPromise = navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      const controllerChange = new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true });
      });
      await Promise.race([
        Promise.all([regPromise, controllerChange]).then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(navigator.serviceWorker.controller ? true : false), 3000)),
      ]);
      swControllerReady = !!navigator.serviceWorker.controller;
      return swControllerReady;
    } catch (err) {
      console.warn('[gxgeogebra] Service Worker 注册失败：', err);
      return false;
    }
  })();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !swControllerReady) {
        showToast('应用已更新，刷新页面后生效', 4000);
      }
    });
  }

  // ---------------------------------------------------------------- 工具
  function showToast(message, duration = 2400) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, duration);
  }

  function getQueryParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch {
      return null;
    }
  }

  function appLabel(id) {
    return APPS.find((a) => a.id === id)?.label || id;
  }

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function formatSize(base64) {
    const bytes = Math.max(0, Math.floor(((base64 || '').length * 3) / 4));
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function safeFileName(name) {
    return (name || 'geogebra').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'geogebra';
  }

  function base64ToBlob(b64) {
    const bin = atob(b64 || '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'application/octet-stream' });
  }

  function arrayBufferToBase64(buf) {
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function downloadBase64(b64, filename) {
    const url = URL.createObjectURL(base64ToBlob(b64));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ---------------------------------------------------------------- IndexedDB
  function openDb() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) {
        dbError = new Error('当前浏览器不支持 IndexedDB');
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const database = req.result;
          if (!database.objectStoreNames.contains(STORE)) {
            const store = database.createObjectStore(STORE, { keyPath: 'id' });
            store.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
        };
        req.onsuccess = () => {
          db = req.result;
          resolve(db);
        };
        req.onerror = () => {
          dbError = req.error || new Error('无法打开 IndexedDB');
          resolve(null);
        };
      } catch (err) {
        dbError = err;
        resolve(null);
      }
    });
  }

  function dbReq(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB 操作失败'));
    });
  }

  async function dbGet(id) {
    if (!db) return null;
    return dbReq(db.transaction(STORE, 'readonly').objectStore(STORE).get(id));
  }

  async function dbPut(work) {
    if (!db) throw dbError || new Error('本地作品库不可用');
    await dbReq(db.transaction(STORE, 'readwrite').objectStore(STORE).put(work));
  }

  async function dbDelete(id) {
    if (!db) throw dbError || new Error('本地作品库不可用');
    await dbReq(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id));
  }

  async function dbGetAll() {
    if (!db) return [];
    return dbReq(db.transaction(STORE, 'readonly').objectStore(STORE).getAll());
  }

  // ---------------------------------------------------------------- 名称输入框
  function askName(title, initial = '') {
    return new Promise((resolve) => {
      const dlg = els.nameDialog;
      const input = els.workNameInput;
      const form = els.nameForm;
      if (!dlg || typeof dlg.showModal !== 'function') {
        const value = window.prompt(title, initial);
        resolve(value ? value.trim().slice(0, 80) : null);
        return;
      }
      els.nameDialogTitle.textContent = title;
      input.value = initial || '';
      let settled = false;

      const finish = (value) => {
        if (settled) return;
        settled = true;
        form.removeEventListener('submit', onSubmit);
        dlg.removeEventListener('close', onClose);
        dlg.removeEventListener('cancel', onCancel);
        resolve(value);
      };
      const onSubmit = (e) => {
        e.preventDefault();
        const submitterValue = e.submitter ? e.submitter.value : 'ok';
        if (submitterValue === 'cancel') {
          finish(null);
          dlg.close('cancel');
          return;
        }
        const value = input.value.trim().slice(0, 80);
        if (!value) {
          input.focus();
          return;
        }
        finish(value);
        dlg.close('ok');
      };
      const onClose = () => finish(null);
      const onCancel = () => finish(null);
      form.addEventListener('submit', onSubmit);
      dlg.addEventListener('close', onClose, { once: true });
      dlg.addEventListener('cancel', onCancel, { once: true });
      dlg.showModal();
      input.focus();
      input.select();
    });
  }

  // ---------------------------------------------------------------- 应用选择页
  function renderLauncher() {
    if (!els.appGrid) return;
    els.appGrid.textContent = '';
    for (const app of APPS) {
      const card = document.createElement('a');
      card.className = 'app-card';
      card.href = `/?app=${encodeURIComponent(app.id)}`;
      card.dataset.app = app.id;
      card.setAttribute('aria-label', `打开 ${app.label}`);

      const top = document.createElement('div');
      top.className = 'app-card-top';

      const badge = document.createElement('span');
      badge.className = 'app-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = app.badge || app.label.slice(0, 1);

      const title = document.createElement('h2');
      title.textContent = app.label;
      top.append(badge, title);

      const desc = document.createElement('p');
      desc.className = 'app-card-desc';
      desc.textContent = app.desc || '';

      const go = document.createElement('span');
      go.className = 'app-card-go';
      go.textContent = '打开';

      card.append(top, desc, go);
      els.appGrid.appendChild(card);
    }
  }

  // ---------------------------------------------------------------- 作品库 UI
  function updateCurrentInfo() {
    if (!els.currentInfo) return;
    let text;
    if (currentWorkId) {
      text = `当前：${currentWorkName || '未命名'}${dirty ? ' · 未保存' : ''}`;
    } else if (dirty) {
      text = '当前：未保存的新作品';
    } else {
      text = '当前：新作品';
    }
    els.currentInfo.textContent = text;
    els.currentInfo.classList.toggle('is-dirty', dirty);
  }

  function makeButton(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${className}`;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderWorks() {
    if (!els.worksList) return;
    els.worksList.textContent = '';
    if (!works.length) {
      const empty = document.createElement('div');
      empty.className = 'works-empty';
      empty.textContent = dbError
        ? `本地作品库不可用：${dbError.message}`
        : inAppMode
          ? '还没有保存的作品。在应用中点击「保存」即可存入本机作品库。'
          : '还没有保存的作品。进入任意应用后点击「作品 → 保存」即可存入本机作品库。';
      els.worksList.appendChild(empty);
      return;
    }
    for (const work of works) {
      const item = document.createElement('div');
      item.className = `work-item${work.id === currentWorkId ? ' is-current' : ''}`;
      item.setAttribute('role', 'listitem');

      const title = document.createElement('div');
      title.className = 'work-title';
      title.textContent = work.name || '未命名作品';
      title.title = work.name || '';

      const meta = document.createElement('div');
      meta.className = 'work-meta';
      meta.textContent = `${appLabel(work.app)} · ${formatTime(work.updatedAt)} · ${formatSize(work.base64)}`;

      const actions = document.createElement('div');
      actions.className = 'work-actions';
      actions.append(
        makeButton('打开', 'btn-light', () => openWork(work.id)),
        makeButton('重命名', 'btn-light', () => renameWork(work.id)),
        makeButton('导出', 'btn-light', () => exportWork(work)),
        makeButton('删除', 'btn-light btn-danger', () => deleteWork(work.id)),
      );

      item.append(title, meta, actions);
      els.worksList.appendChild(item);
    }
  }

  async function refreshWorks() {
    try {
      works = (await dbGetAll()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch (err) {
      works = [];
      dbError = err;
    }
    renderWorks();
  }

  function openLibrary() {
    els.overlay.hidden = false;
    els.library.classList.add('is-open');
    els.library.setAttribute('aria-hidden', 'false');
    els.btnLibrary.setAttribute('aria-expanded', 'true');
    refreshWorks();
  }

  function closeLibrary() {
    els.overlay.hidden = true;
    els.library.classList.remove('is-open');
    els.library.setAttribute('aria-hidden', 'true');
    els.btnLibrary.setAttribute('aria-expanded', 'false');
  }

  // ---------------------------------------------------------------- 作品操作
  function markDirty() {
    if (loadingWork || !appletReady) return;
    if (!dirty) {
      dirty = true;
      updateCurrentInfo();
    }
  }

  function getLiveBase64() {
    if (!appletReady || !window.ggbApplet || typeof window.ggbApplet.getBase64 !== 'function') {
      throw new Error('GeoGebra 尚未加载完成');
    }
    const value = window.ggbApplet.getBase64();
    if (typeof value !== 'string' || !value) throw new Error('无法读取当前作品数据');
    return value;
  }

  function updateUrlWithOpen(id) {
    if (!inAppMode) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('app', appName);
      if (id) url.searchParams.set('open', id);
      else url.searchParams.delete('open');
      window.history.replaceState(null, '', url.pathname + url.search);
    } catch {
      /* ignore */
    }
  }

  async function saveCurrent({ asNew = false, promptName = false, silent = false } = {}) {
    if (!inAppMode || !appletReady) {
      if (!silent) showToast('GeoGebra 尚未加载完成');
      return false;
    }
    let base64;
    try {
      base64 = getLiveBase64();
    } catch (err) {
      if (!silent) showToast(err.message || '读取作品失败');
      return false;
    }

    let existing = null;
    if (!asNew && currentWorkId) {
      try {
        existing = await dbGet(currentWorkId);
      } catch {
        existing = null;
      }
    }

    let name = existing?.name || currentWorkName || '';
    if (!existing || promptName) {
      const fallback =
        existing?.name ||
        `${appLabel(appName)} ${new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
      const input = await askName(promptName && existing ? '另存为新作品' : '保存作品', fallback);
      if (!input) return false;
      name = input;
    }

    const now = Date.now();
    const work = existing
      ? { ...existing, name, app: appName, base64, updatedAt: now }
      : { id: newId(), name, app: appName, base64, createdAt: now, updatedAt: now };

    try {
      await dbPut(work);
    } catch (err) {
      if (!silent) showToast(`保存失败：${err.message || err}`);
      return false;
    }

    const isNew = !existing;
    currentWorkId = work.id;
    currentWorkName = work.name;
    dirty = false;
    updateUrlWithOpen(work.id);
    updateCurrentInfo();
    await refreshWorks();
    if (!silent) showToast(isNew ? '已保存到作品库' : '已保存');
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch {
      /* ignore */
    }
    return true;
  }

  async function openWork(id) {
    let work = null;
    try {
      work = await dbGet(id);
    } catch (err) {
      showToast(`打开失败：${err.message || err}`);
      return;
    }
    if (!work) {
      showToast('作品不存在');
      await refreshWorks();
      return;
    }
    const targetApp = APPS.some((a) => a.id === work.app) ? work.app : appName || 'classic';
    if (!inAppMode || targetApp !== appName) {
      if (inAppMode && dirty && currentWorkId) await saveCurrent({ silent: true });
      window.location.href = `/?app=${encodeURIComponent(targetApp)}&open=${encodeURIComponent(work.id)}`;
      return;
    }
    loadingWork = true;
    try {
      window.ggbApplet.setBase64(work.base64);
    } catch (err) {
      loadingWork = false;
      showToast(`打开失败：${err.message || err}`);
      return;
    }
    currentWorkId = work.id;
    currentWorkName = work.name;
    dirty = false;
    setTimeout(() => {
      loadingWork = false;
    }, 500);
    updateUrlWithOpen(work.id);
    updateCurrentInfo();
    renderWorks();
    closeLibrary();
    showToast(`已打开：${work.name}`);
  }

  async function renameWork(id) {
    let work = null;
    try {
      work = await dbGet(id);
    } catch {
      work = null;
    }
    if (!work) return;
    const name = await askName('重命名作品', work.name || '');
    if (!name) return;
    work.name = name;
    work.updatedAt = Date.now();
    try {
      await dbPut(work);
    } catch (err) {
      showToast(`重命名失败：${err.message || err}`);
      return;
    }
    if (currentWorkId === id) currentWorkName = name;
    updateCurrentInfo();
    await refreshWorks();
    showToast('已重命名');
  }

  async function deleteWork(id) {
    const work = works.find((w) => w.id === id);
    const name = work?.name || '该作品';
    if (!window.confirm(`确定删除「${name}」吗？此操作不可撤销。`)) return;
    try {
      await dbDelete(id);
    } catch (err) {
      showToast(`删除失败：${err.message || err}`);
      return;
    }
    if (currentWorkId === id) {
      currentWorkId = null;
      currentWorkName = null;
      updateUrlWithOpen(null);
      updateCurrentInfo();
    }
    await refreshWorks();
    showToast('已删除');
  }

  function exportWork(work) {
    if (!work?.base64) {
      showToast('没有可导出的内容');
      return;
    }
    downloadBase64(work.base64, `${safeFileName(work.name)}.ggb`);
    showToast('已导出 .ggb 文件');
  }

  function exportCurrent() {
    if (!appletReady) return;
    try {
      const base64 = getLiveBase64();
      const name = currentWorkName || (appName ? appLabel(appName) : 'geogebra');
      downloadBase64(base64, `${safeFileName(name)}.ggb`);
      showToast('已导出 .ggb 文件');
    } catch (err) {
      showToast(err.message || '导出失败');
    }
  }

  async function newWork() {
    if (!inAppMode || !appletReady) return;
    if (dirty && currentWorkId) await saveCurrent({ silent: true });
    loadingWork = true;
    try {
      if (typeof window.ggbApplet.newConstruction === 'function') window.ggbApplet.newConstruction();
      else if (typeof window.ggbApplet.reset === 'function') window.ggbApplet.reset();
    } catch (err) {
      console.warn('[gxgeogebra] 新建作品失败：', err);
    }
    currentWorkId = null;
    currentWorkName = null;
    dirty = false;
    setTimeout(() => {
      loadingWork = false;
    }, 400);
    updateUrlWithOpen(null);
    updateCurrentInfo();
    renderWorks();
    showToast('已新建空白作品');
  }

  async function importFile(file) {
    if (!file) return;
    if (!inAppMode || !appletReady) {
      showToast('请先进入一个应用再导入 .ggb');
      return;
    }
    let base64;
    try {
      base64 = arrayBufferToBase64(await file.arrayBuffer());
    } catch (err) {
      showToast('读取文件失败');
      return;
    }
    loadingWork = true;
    try {
      window.ggbApplet.setBase64(base64);
    } catch (err) {
      loadingWork = false;
      showToast('无法打开这个 .ggb 文件');
      return;
    }
    const now = Date.now();
    const name = (file.name || '导入作品').replace(/\.ggb$/i, '').slice(0, 80) || '导入作品';
    const work = { id: newId(), name, app: appName, base64, createdAt: now, updatedAt: now };
    try {
      await dbPut(work);
      currentWorkId = work.id;
      currentWorkName = work.name;
      dirty = false;
      updateUrlWithOpen(work.id);
      updateCurrentInfo();
      await refreshWorks();
      showToast('已导入并保存到作品库');
    } catch (err) {
      showToast(`已打开，但保存到作品库失败：${err.message || err}`);
    }
    setTimeout(() => {
      loadingWork = false;
    }, 500);
    closeLibrary();
  }

  // ---------------------------------------------------------------- 全屏应用页
  function showLoadingError(message) {
    if (!els.loading) return;
    els.loading.classList.remove('is-hidden');
    if (els.loadingTitle) els.loadingTitle.textContent = 'GeoGebra 加载失败';
    if (els.loadingSub) els.loadingSub.textContent = message || '请检查网络后刷新重试';
  }

  async function goHome() {
    if (!inAppMode) return;
    if (dirty && currentWorkId) {
      await saveCurrent({ silent: true });
    } else if (dirty && !currentWorkId) {
      if (!window.confirm('当前作品尚未保存到作品库，返回应用列表后可能丢失。继续？')) return;
    }
    window.location.href = '/';
  }

  // 视口/软键盘适配：容器跟随 visualViewport 高度，避免安卓/iOS 键盘打开后下方留白。
  function updateViewportVars() {
    const vv = window.visualViewport;
    const w = Math.round((vv && vv.width) || window.innerWidth);
    const h = Math.round((vv && vv.height) || window.innerHeight);
    const top = Math.round((vv && vv.offsetTop) || 0);
    const style = document.documentElement.style;
    style.setProperty('--app-width', `${w}px`);
    style.setProperty('--app-height', `${h}px`);
    style.setProperty('--app-top', `${top}px`);
    scheduleAppletResize();
  }

  function scheduleAppletResize() {
    if (!inAppMode) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!appletReady || !window.ggbApplet) return;
      const w = Math.max(160, els.stage.clientWidth);
      const h = Math.max(160, els.stage.clientHeight);
      try {
        if (typeof window.ggbApplet.setSize === 'function') window.ggbApplet.setSize(w, h);
        else {
          if (typeof window.ggbApplet.setWidth === 'function') window.ggbApplet.setWidth(w);
          if (typeof window.ggbApplet.setHeight === 'function') window.ggbApplet.setHeight(h);
        }
      } catch {
        /* ignore */
      }
    }, 140);
  }

  function setupViewport() {
    window.addEventListener('resize', updateViewportVars);
    window.addEventListener('orientationchange', () => setTimeout(updateViewportVars, 250));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', updateViewportVars);
      window.visualViewport.addEventListener('scroll', updateViewportVars);
    }
    updateViewportVars();
  }

  async function initGeoGebra() {
    if (!window.GGBApplet) {
      showLoadingError('未能加载 deployggb.js');
      return;
    }
    await swReadyPromise;
    updateViewportVars();

    const width = Math.max(200, els.stage.clientWidth || window.innerWidth);
    const height = Math.max(160, els.stage.clientHeight || window.innerHeight);
    const params = {
      appName,
      width,
      height,
      showToolBar: true,
      showMenuBar: true,
      showAlgebraInput: true,
      enableRightClick: true,
      enableShiftDragZoom: true,
      showResetIcon: true,
      language: 'zh_CN',
      useBrowserForJS: false,
    };
    try {
      const applet = new GGBApplet(params, true);
      applet.setHTML5Codebase(`/vendor/geogebra/${GGB_VERSION}/HTML5/5.0/web3d/`);
      applet.inject('ggb-element');
    } catch (err) {
      console.error('[gxgeogebra] inject 失败：', err);
      showLoadingError(err.message);
      return;
    }

    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (
        window.ggbApplet &&
        typeof window.ggbApplet.evalCommand === 'function' &&
        typeof window.ggbApplet.getBase64 === 'function'
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!window.ggbApplet || typeof window.ggbApplet.evalCommand !== 'function') {
      showLoadingError('等待 GeoGebra 初始化超时，请检查网络或刷新重试');
      return;
    }

    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    appletReady = true;
    window.__gxGgbReady = true;
    els.loading.classList.add('is-hidden');
    scheduleAppletResize();

    // 监听作品变化，用于未保存标记。
    const markDirtySafe = () => markDirty();
    for (const fnName of [
      'registerUpdateListener',
      'registerAddListener',
      'registerRemoveListener',
      'registerRenameListener',
      'registerClearListener',
      'registerDeleteListener',
    ]) {
      try {
        if (typeof window.ggbApplet[fnName] === 'function') window.ggbApplet[fnName](markDirtySafe);
      } catch {
        /* ignore */
      }
    }

    // 打开 URL 指定作品。
    if (pendingOpenWork) {
      const work = pendingOpenWork;
      pendingOpenWork = null;
      loadingWork = true;
      try {
        window.ggbApplet.setBase64(work.base64);
        currentWorkId = work.id;
        currentWorkName = work.name;
        dirty = false;
        updateUrlWithOpen(work.id);
      } catch (err) {
        console.warn('[gxgeogebra] 恢复作品失败：', err);
        showToast('未能打开上次保存的作品');
      }
      setTimeout(() => {
        loadingWork = false;
      }, 500);
    }

    updateCurrentInfo();
    await refreshWorks();
  }

  // ---------------------------------------------------------------- 全屏与 PWA 安装
  function updateFullscreenUi() {
    if (!els.btnFullscreen) return;
    const active = !!document.fullscreenElement;
    els.btnFullscreen.setAttribute('aria-pressed', active ? 'true' : 'false');
    els.btnFullscreen.title = active ? '退出全屏' : '全屏';
    els.btnFullscreen.setAttribute('aria-label', active ? '退出全屏' : '全屏');
    const txt = els.btnFullscreen.querySelector('.app-bar-txt');
    if (txt) txt.textContent = active ? '退出' : '全屏';
  }

  function setupFullscreen() {
    if (!els.btnFullscreen) return;
    if (!document.documentElement.requestFullscreen) {
      els.btnFullscreen.hidden = true;
      return;
    }
    els.btnFullscreen.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        showToast('无法切换全屏（可在浏览器菜单中手动全屏）');
      }
    });
    document.addEventListener('fullscreenchange', updateFullscreenUi);
    updateFullscreenUi();
  }

  function isStandalone() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function setupInstallPrompt() {
    if (!els.btnInstall || isStandalone()) return;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      installPromptEvent = e;
      els.btnInstall.hidden = false;
    });
    window.addEventListener('appinstalled', () => {
      installPromptEvent = null;
      els.btnInstall.hidden = true;
      showToast('已安装到桌面');
    });
    const ua = navigator.userAgent || '';
    const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos && /Safari/.test(ua) && !/CriOS|FxiOS|Edgios/.test(ua)) {
      els.btnInstall.hidden = false;
      els.btnInstall.addEventListener('click', () => {
        window.alert('在 Safari 中点击底部「分享」按钮，然后选择「添加到主屏幕」。');
      });
    }
  }

  async function onInstallClick() {
    if (!installPromptEvent) return;
    const ev = installPromptEvent;
    installPromptEvent = null;
    ev.prompt();
    try {
      await ev.userChoice;
    } catch {
      /* ignore */
    }
    els.btnInstall.hidden = true;
  }

  // ---------------------------------------------------------------- 启动
  async function loadApps() {
    try {
      const res = await fetch('/apps.json', { cache: 'no-cache' });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list) && list.length) APPS = list;
      }
    } catch {
      /* fallback */
    }
    const queryApp = getQueryParam('app');
    inAppMode = APPS.some((a) => a.id === queryApp);
    appName = inAppMode ? queryApp : null;

    if (els.versionLabel) els.versionLabel.textContent = `GeoGebra ${GGB_VERSION}`;
    if (els.versionLabelHome) els.versionLabelHome.textContent = `GeoGebra ${GGB_VERSION}`;

    await openDb();
    const openId = getQueryParam('open');

    if (!inAppMode) {
      // 从旧链接 /?open=id（没有 app）进入时，自动跳转到对应应用
      if (openId) {
        const work = await dbGet(openId).catch(() => null);
        if (work && APPS.some((a) => a.id === work.app)) {
          window.location.replace(`/?app=${encodeURIComponent(work.app)}&open=${encodeURIComponent(work.id)}`);
          return false;
        }
      }
      document.title = 'GeoGebra 数学应用';
      renderLauncher();
      return true;
    }

    document.title = `${appLabel(appName)} · GeoGebra`;
    if (openId) {
      const work = await dbGet(openId).catch(() => null);
      if (work) {
        const workApp = APPS.some((a) => a.id === work.app) ? work.app : appName;
        if (workApp !== appName) {
          window.location.replace(`/?app=${encodeURIComponent(workApp)}&open=${encodeURIComponent(work.id)}`);
          return false;
        }
        pendingOpenWork = work;
      }
    }
    return true;
  }

  function bindEvents() {
    els.btnHome.addEventListener('click', goHome);
    els.btnLibrary.addEventListener('click', openLibrary);
    if (els.btnLibraryHome) els.btnLibraryHome.addEventListener('click', openLibrary);
    els.btnCloseLibrary.addEventListener('click', closeLibrary);
    els.overlay.addEventListener('click', closeLibrary);
    if (els.btnSave) els.btnSave.addEventListener('click', () => saveCurrent());
    if (els.btnSaveAs) els.btnSaveAs.addEventListener('click', () => saveCurrent({ asNew: true, promptName: true }));
    if (els.btnNew) els.btnNew.addEventListener('click', newWork);
    if (els.btnExportCurrent) els.btnExportCurrent.addEventListener('click', exportCurrent);
    if (els.fileImport) {
      els.fileImport.addEventListener('change', async () => {
        const file = els.fileImport.files && els.fileImport.files[0];
        els.fileImport.value = '';
        if (file) await importFile(file);
      });
    }
    if (els.btnInstall) els.btnInstall.addEventListener('click', onInstallClick);
    if (els.btnFullscreen) setupFullscreen();

    window.addEventListener('keydown', (e) => {
      if (inAppMode && (e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (appletReady) saveCurrent();
      }
      if (e.key === 'Escape' && els.library.classList.contains('is-open')) closeLibrary();
    });
    document.addEventListener('visibilitychange', () => {
      if (inAppMode && document.visibilityState === 'hidden' && appletReady && dirty && currentWorkId && !loadingWork) {
        saveCurrent({ silent: true });
      }
    });
    setInterval(() => {
      if (inAppMode && appletReady && dirty && currentWorkId && !loadingWork) saveCurrent({ silent: true });
    }, 20000);
    window.addEventListener('online', () => showToast('网络已恢复'));
    window.addEventListener('offline', () => showToast('已离线，已缓存的功能仍可使用', 3500));
  }

  async function boot() {
    setupInstallPrompt();
    const proceed = await loadApps();
    if (proceed === false) return;
    setupViewport();
    bindEvents();

    if (inAppMode) {
      document.body.classList.add('app-mode');
      els.launcher.hidden = true;
      els.stage.hidden = false;
      els.drawerToolbar.hidden = false;
      els.currentInfo.hidden = false;
      updateCurrentInfo();
      updateViewportVars();
      await initGeoGebra();
    } else {
      document.body.classList.add('launcher-mode');
      els.launcher.hidden = false;
      els.stage.hidden = true;
      els.drawerToolbar.hidden = true;
      els.currentInfo.hidden = true;
      if (els.worksHint) els.worksHint.textContent = '作品保存在此设备浏览器中（IndexedDB）；点击「打开」会进入对应应用。';
      await refreshWorks();
    }
  }

  boot().catch((err) => {
    console.error('[gxgeogebra] 启动失败：', err);
    if (inAppMode) showLoadingError(err?.message);
  });
})();
