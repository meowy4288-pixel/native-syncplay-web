'use strict';

/**
 * Electron host for the native Syncplay web client.
 *
 * Layout:
 *   BrowserWindow (shell UI: toolbar, room panel, logs)
 *     +-- WebContentsView (the actual website, sandboxed, no Node)
 *
 * The sync engine speaks Syncplay TCP directly; the page preload adapter is
 * the only bridge to the embedded player.
 */

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  shell,
} = require('electron');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

const { SyncplayEngine } = require('./engine');

const DEFAULT_SETTINGS = {
  host: 'syncplay.pl',
  port: 8999,
  tls: true,
  room: 'syncplay-web',
  username: 'user-' + Math.random().toString(36).slice(2, 8),
  password: '',
  rememberPassword: false,
  leaderMode: false,
  autoConnect: true,
  lastUrl: '',
  sidebar: true,
  windowBounds: null,
  theme: 'purple',
};

const DEFAULT_VIEW_BOUNDS = { x: 0, y: 112, width: 1100, height: 640 };

let settings = { ...DEFAULT_SETTINGS };
let win = null;
let view = null;
let chatWin = null;
let chatDotWin = null;
let chatUnread = 0;
let engine = null;
let blocker = null;
let blockerReady = null;
let viewBounds = { ...DEFAULT_VIEW_BOUNDS };
let savedViewBounds = null;
let fullscreen = false;

// frameKey -> { frame, sample, lastSeen, isTop }
const frames = new Map();
let activeFrameKey = null;
let lastUiStateSentAt = 0;
let uiStateTimer = null;
let pendingUiState = false;

// --------------------------------------------------------------------- settings

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    merged.port = Number(merged.port) || DEFAULT_SETTINGS.port;
    merged.tls = !!merged.tls;
    merged.leaderMode = !!merged.leaderMode;
    merged.sidebar = merged.sidebar !== false;
    merged.theme = ['light', 'dark', 'purple'].includes(merged.theme) ? merged.theme : 'purple';
    if (!merged.rememberPassword) merged.password = '';
    settings = merged;
  } catch {
    settings = { ...DEFAULT_SETTINGS };
    if (profileName) {
      settings.username = `user-${profileName.replace(/^dev-/, '').slice(0, 8)}`;
    }
  }
}

function saveSettings() {
  const toSave = { ...settings };
  if (!toSave.rememberPassword) toSave.password = '';
  if (win && !win.isDestroyed() && !win.isMaximized() && !win.isFullScreen()) {
    toSave.windowBounds = win.getBounds();
  }
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(toSave, null, 2));
  } catch (err) {
    log('error', `Could not save settings: ${err.message}`);
  }
}

function engineSettings() {
  return {
    host: settings.host,
    port: settings.port,
    tls: settings.tls,
    room: settings.room,
    username: settings.username,
    password: settings.password,
  };
}

// ------------------------------------------------------------------------- nav

function normalizeUrl(input) {
  let value = String(input || '').trim();
  if (!value) return null;
  if (value === 'about:blank') return 'about:blank';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) value = 'https://' + value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function navSnapshot() {
  if (!view) {
    return { url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
  }
  const wc = view.webContents;
  return {
    url: wc.getURL(),
    title: wc.getTitle(),
    loading: wc.isLoading(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  };
}

function sendNav() {
  sendToUi('sp:nav', navSnapshot());
}

function navigate(input) {
  const url = normalizeUrl(input);
  if (!url || !view) return false;
  settings.lastUrl = url === 'about:blank' ? '' : url;
  saveSettings();
  view.webContents.loadURL(url).catch((err) => log('error', `Navigation failed: ${err.message}`));
  return true;
}

// -------------------------------------------------------------------- UI state

function log(level, message) {
  sendToUi('sp:log', { level, message, ts: Date.now() });
}

function sendToUi(channel, payload) {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
  if (chatWin && !chatWin.isDestroyed()) {
    chatWin.webContents.send(channel, payload);
  }
}

function uiState() {
  return {
    engine: engine ? engine.snapshot() : null,
    nav: navSnapshot(),
    settings: {
      ...settings,
      password: settings.password ? '***' : '',
    },
    adblock: { ...adblockStats },
    platform: process.platform,
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    },
  };
}

function scheduleUiState() {
  pendingUiState = true;
  if (uiStateTimer) return;
  const elapsed = Date.now() - lastUiStateSentAt;
  const delay = Math.max(0, 120 - elapsed);
  uiStateTimer = setTimeout(() => {
    uiStateTimer = null;
    if (!pendingUiState) return;
    pendingUiState = false;
    lastUiStateSentAt = Date.now();
    sendToUi('sp:state', uiState());
  }, delay);
}

// ------------------------------------------------------------------ page frames

function scoreFrame(entry) {
  const sample = entry.sample;
  if (!sample || !sample.hasVideo) return -1;
  let score = 0;
  if (!sample.paused) score += 100;
  if (sample.readyState >= 2) score += 10;
  if (sample.duration > 0) score += 5;
  score += Math.min((sample.area || 0) / 200000, 5);
  if (entry.isTop) score += 1;
  return score;
}

function pickActiveFrame() {
  let bestKey = null;
  let bestScore = -1;
  for (const [key, entry] of frames) {
    const score = scoreFrame(entry);
    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }
  if (bestKey !== activeFrameKey) {
    activeFrameKey = bestKey;
    if (engine) engine.playerDetached();
    if (bestKey) log('info', `Active video frame: ${frames.get(bestKey).sample.title || bestKey}`);
    scheduleUiState();
  }
}

function pruneFrames() {
  const cutoff = Date.now() - 8000;
  let changed = false;
  for (const [key, entry] of frames) {
    if (entry.lastSeen < cutoff) {
      frames.delete(key);
      changed = true;
    }
  }
  if (changed) pickActiveFrame();
}

function clearFrames() {
  frames.clear();
  activeFrameKey = null;
  if (engine) engine.playerDetached();
  scheduleUiState();
}

function activeFrame() {
  if (!activeFrameKey) return null;
  return frames.get(activeFrameKey) || null;
}

function sendToActiveFrame(channel, payload) {
  const entry = activeFrame();
  if (!entry || !entry.frame) return false;
  try {
    entry.frame.send(channel, payload);
    return true;
  } catch {
    frames.delete(activeFrameKey);
    activeFrameKey = null;
    return false;
  }
}

// ---------------------------------------------------------------------- adblock

let adblockStats = { blocked: 0, allowed: 0, enabled: false, engine: 'none', ready: false };

function resetAdblockStats() {
  adblockStats = { blocked: 0, allowed: 0, enabled: false, engine: 'none', ready: false };
}

async function initBlocker() {
  if (blockerReady) return blockerReady;
  blockerReady = (async () => {
    const cachePath = path.join(app.getPath('userData'), 'adblock-engine-full.bin');
    try {
      blocker = await ElectronBlocker.fromPrebuiltFull(fetch, {
        path: cachePath,
        read: fs.promises.readFile,
        write: fs.promises.writeFile,
      });
      blocker.on('request-blocked', () => {
        adblockStats.blocked += 1;
        scheduleUiState();
      });
      blocker.on('request-allowed', () => {
        adblockStats.allowed += 1;
      });
      adblockStats.ready = true;
      adblockStats.engine = 'ghostery-full';
      log('info', 'Adblocker ready (full lists)');
    } catch (err) {
      blocker = null;
      adblockStats.ready = false;
      adblockStats.engine = 'error';
      log('warn', `Adblocker unavailable: ${err.message}`);
    }
    return blocker;
  })();
  return blockerReady;
}

function enableBlockerForSession(ses) {
  if (!ses) return Promise.resolve(false);
  const attach = (b) => {
    if (!b) return false;
    try {
      if (blocker && b === blocker && adblockStats.enabled) return true;
      b.enableBlockingInSession(ses);
      adblockStats.enabled = true;
      log('info', 'Adblocker enabled for webview session');
      return true;
    } catch (err) {
      log('warn', `Adblocker attach failed: ${err.message}`);
      return false;
    }
  };
  if (blocker) return Promise.resolve(attach(blocker));
  if (blockerReady) return blockerReady.then(attach).catch(() => false);
  return Promise.resolve(false);
}

// ------------------------------------------------------------------- extensions

let extensionReady = null;

function findBuiltinExtension() {
  const candidates = [
    process.env.SYNCPLAY_EXTENSION_PATH,
    path.join(app.getAppPath(), 'extensions', 'uBlock0.chromium'),
    path.join(app.getAppPath(), 'extensions', 'ubol'),
    path.join(process.resourcesPath || '', 'extensions', 'uBlock0.chromium'),
    path.join(process.resourcesPath || '', 'extensions', 'ubol'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const manifest = path.join(candidate, 'manifest.json');
      if (fs.existsSync(manifest)) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

async function initBuiltinExtension(ses) {
  if (extensionReady) return extensionReady;
  extensionReady = (async () => {
    const extPath = findBuiltinExtension();
    if (!extPath) return null;
    try {
      const loader = ses.extensions && typeof ses.extensions.loadExtension === 'function'
        ? ses.extensions.loadExtension.bind(ses.extensions)
        : ses.loadExtension.bind(ses);
      const ext = await loader(extPath, { allowFileAccess: true });
      log('info', `Loaded extension: ${ext.name || path.basename(extPath)} (${ext.id})`);
      return ext;
    } catch (err) {
      log('warn', `Extension load failed (${extPath}): ${err.message}`);
      return null;
    }
  })();
  return extensionReady;
}

// ------------------------------------------------------------------- window UI

function createWindow() {
  const bounds = settings.windowBounds || { width: 1280, height: 820 };

  win = new BrowserWindow({
    width: bounds.width || 1280,
    height: bounds.height || 820,
    x: bounds.x,
    y: bounds.y,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0f1318',
    title: profileName ? `Syncplay Web Client [${profileName}]` : 'Syncplay Web Client',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    if (settings.autoConnect && !engine.logged) engine.connect();
  });


  view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'page-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      safeDialogs: true,
    },
  });
  win.contentView.addChildView(view);
  const adblockReady = Promise.race([
    initBuiltinExtension(view.webContents.session)
      .catch(() => null)
      .then(() => enableBlockerForSession(view.webContents.session)),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);

  // A normal Chrome UA avoids "unsupported browser" walls on video sites.
  try {
    const ua = view.webContents
      .getUserAgent()
      .replace(/\sElectron\/[\d.]+/g, '')
      .replace(/\ssyncplay-client\/[\d.]+/g, '')
      .replace(/\sSyncplay Web Client\/[\d.]+/g, '');
    view.webContents.setUserAgent(ua);
  } catch {
    /* ignore */
  }

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (normalizeUrl(url)) navigate(url);
    return { action: 'deny' };
  });

  view.webContents.on('will-navigate', (event, url) => {
    if (!normalizeUrl(url)) {
      event.preventDefault();
      log('warn', `Blocked navigation to ${url.slice(0, 80)}`);
    }
  });

  view.webContents.on('will-redirect', (event, url) => {
    if (!normalizeUrl(url)) {
      event.preventDefault();
      log('warn', `Blocked redirect to ${url.slice(0, 80)}`);
    }
  });

  view.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    log('warn', 'Blocked <webview> attach');
  });

  view.webContents.on('did-start-navigation', (event, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) clearFrames();
    sendNav();
  });
  view.webContents.on('did-navigate', () => {
    sendNav();
    scheduleUiState();
  });
  view.webContents.on('did-navigate-in-page', sendNav);
  view.webContents.on('did-start-loading', sendNav);
  view.webContents.on('did-stop-loading', () => {
    sendNav();
    scheduleUiState();
  });
  view.webContents.on('page-title-updated', () => {
    sendNav();
    scheduleUiState();
  });
  view.webContents.on('render-process-gone', (event, details) => {
    log('error', `Page renderer gone: ${details.reason}`);
  });
  view.webContents.on('enter-html-full-screen', () => {
    fullscreen = true;
    savedViewBounds = { ...viewBounds };
    const [width, height] = win.getContentSize();
    setViewBounds({ x: 0, y: 0, width, height });
    sendToUi('sp:fullscreen', true);
  });
  view.webContents.on('leave-html-full-screen', () => {
    fullscreen = false;
    if (savedViewBounds) setViewBounds(savedViewBounds);
    savedViewBounds = null;
    sendToUi('sp:fullscreen', false);
  });

  // Only allow fullscreen; deny geolocation, notifications, midi, etc.
  view.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
    callback(permission === 'fullscreen');
  });
  view.webContents.session.setPermissionCheckHandler((wc, permission) => permission === 'fullscreen');
  view.webContents.session.setDisplayMediaRequestHandler((request, callback) => callback({}));

  view.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (ctrl && input.key.toLowerCase() === 'l') {
      event.preventDefault();
      sendToUi('sp:focus-url');
    } else if (ctrl && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      view.webContents.reload();
    } else if (input.key === 'F5') {
      event.preventDefault();
      view.webContents.reload();
    } else if (input.alt && input.key === 'Left') {
      event.preventDefault();
      if (view.webContents.navigationHistory.canGoBack()) view.webContents.navigationHistory.goBack();
    } else if (input.alt && input.key === 'Right') {
      event.preventDefault();
      if (view.webContents.navigationHistory.canGoForward()) view.webContents.navigationHistory.goForward();
    } else if (ctrl && input.shift && input.key.toLowerCase() === 'i') {
      event.preventDefault();
      view.webContents.openDevTools({ mode: 'detach' });
    } else if (input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });

  setViewBounds(viewBounds);
  adblockReady.catch(() => {}).then(() => {
    if (settings.lastUrl) navigate(settings.lastUrl);
  });

  win.on('resize', () => {
    if (fullscreen) {
      const [width, height] = win.getContentSize();
      setViewBounds({ x: 0, y: 0, width, height });
    }
    scheduleUiState();
  });
  win.on('minimize', () => { if (chatDotWin && !chatDotWin.isDestroyed()) chatDotWin.hide(); });
  win.on('restore', () => { if (chatDotWin && !chatDotWin.isDestroyed()) chatDotWin.showInactive(); });
  win.on('show', () => { if (chatDotWin && !chatDotWin.isDestroyed()) chatDotWin.showInactive(); });
  win.on('close', saveSettings);
  win.on('closed', () => {
    if (chatWin && !chatWin.isDestroyed()) chatWin.close();
    chatWin = null;
    closeChatDotWindow();
    win = null;
    view = null;
  });
}

function chatWindowState() {
  return { open: !!(chatWin && !chatWin.isDestroyed()) };
}

function createChatWindow() {
  if (chatWin && !chatWin.isDestroyed()) {
    if (chatWin.isMinimized()) chatWin.restore();
    chatWin.show();
    chatWin.focus();
    return chatWin;
  }
  chatWin = new BrowserWindow({
    width: 420,
    height: 520,
    minWidth: 300,
    minHeight: 320,
    backgroundColor: '#13101f',
    title: 'Syncplay Chat',
    alwaysOnTop: true,
    skipTaskbar: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  chatWin.loadFile(path.join(__dirname, '..', 'renderer', 'chat-window.html'));
  chatWin.webContents.once('did-finish-load', () => {
    if (chatWin && !chatWin.isDestroyed()) {
      chatWin.webContents.send('sp:state', uiState());
    }
  });
  chatWin.on('closed', () => {
    chatWin = null;
    sendToUi('sp:chat-window-state', chatWindowState());
  });
  sendToUi('sp:chat-window-state', chatWindowState());
  return chatWin;
}

function chatDotState() {
  const chatOpen = !!(chatWin && !chatWin.isDestroyed() && chatWin.isVisible() && !chatWin.isMinimized());
  return { unread: chatUnread, chatOpen };
}

function sendChatDotState() {
  const state = chatDotState();
  sendToUi('sp:chat-unread', state);
  if (chatDotWin && !chatDotWin.isDestroyed()) {
    chatDotWin.webContents.send('sp:chat-unread', state);
  }
}

function clearChatUnread() {
  if (chatUnread === 0) {
    sendChatDotState();
    return;
  }
  chatUnread = 0;
  sendChatDotState();
}

function markChatUnread() {
  const chatOpen = !!(chatWin && !chatWin.isDestroyed() && chatWin.isVisible() && !chatWin.isMinimized() && chatWin.isFocused());
  if (chatOpen) return;
  chatUnread += 1;
  sendChatDotState();
}

function getChatDotBounds() {
  const { screen } = require('electron');
  const parent = win && !win.isDestroyed() ? win : null;
  const display = parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const size = 56;
  const margin = 20;
  return {
    width: size,
    height: size,
    x: Math.round(area.x + area.width - size - margin),
    y: Math.round(area.y + area.height - size - margin),
  };
}

function createChatDotWindow() {
  if (chatDotWin && !chatDotWin.isDestroyed()) return chatDotWin;
  const bounds = getChatDotBounds();
  chatDotWin = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  try { chatDotWin.setAlwaysOnTop(true, 'screen-saver'); } catch {}
  try { chatDotWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch {}
  chatDotWin.loadFile(path.join(__dirname, '..', 'renderer', 'chat-dot.html'));
  chatDotWin.webContents.once('did-finish-load', () => {
    if (chatDotWin && !chatDotWin.isDestroyed()) {
      chatDotWin.webContents.send('sp:chat-unread', chatDotState());
    }
  });
  chatDotWin.on('closed', () => { chatDotWin = null; });
  return chatDotWin;
}

function closeChatDotWindow() {
  if (chatDotWin && !chatDotWin.isDestroyed()) chatDotWin.close();
  chatDotWin = null;
}

function createChatWindow() {
  if (chatWin && !chatWin.isDestroyed()) {
    if (chatWin.isMinimized()) chatWin.restore();
    chatWin.show();
    chatWin.focus();
    clearChatUnread();
    return chatWin;
  }
  chatWin = new BrowserWindow({
    width: 420,
    height: 520,
    minWidth: 300,
    minHeight: 320,
    backgroundColor: '#13101f',
    title: 'Syncplay Chat',
    alwaysOnTop: true,
    skipTaskbar: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  try { chatWin.setAlwaysOnTop(true, 'screen-saver'); } catch {}
  try { chatWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch {}
  chatWin.loadFile(path.join(__dirname, '..', 'renderer', 'chat-window.html'));
  chatWin.webContents.once('did-finish-load', () => {
    if (chatWin && !chatWin.isDestroyed()) {
      chatWin.webContents.send('sp:state', uiState());
    }
  });
  chatWin.on('focus', () => { clearChatUnread(); sendChatDotState(); });
  chatWin.on('show', () => { sendChatDotState(); });
  chatWin.on('closed', () => {
    chatWin = null;
    sendToUi('sp:chat-window-state', chatWindowState());
    sendChatDotState();
  });
  clearChatUnread();
  sendToUi('sp:chat-window-state', chatWindowState());
  return chatWin;
}

function closeChatWindow() {
  if (chatWin && !chatWin.isDestroyed()) chatWin.close();
  chatWin = null;
  sendToUi('sp:chat-window-state', chatWindowState());
  sendChatDotState();
}

function toggleChatWindow() {
  if (chatWin && !chatWin.isDestroyed()) {
    if (chatWin.isMinimized() || !chatWin.isVisible()) {
      chatWin.restore();
      chatWin.show();
      chatWin.focus();
      clearChatUnread();
      sendToUi('sp:chat-window-state', chatWindowState());
    } else {
      closeChatWindow();
    }
  } else {
    createChatWindow();
  }
}

let viewHidden = false;

function setViewBounds(bounds) {
  viewBounds = {
    x: Math.max(0, Math.round(bounds.x || 0)),
    y: Math.max(0, Math.round(bounds.y || 0)),
    width: Math.max(0, Math.round(bounds.width || 0)),
    height: Math.max(0, Math.round(bounds.height || 0)),
  };
  if (view && !view.webContents.isDestroyed() && !viewHidden) view.setBounds(viewBounds);
}

function setViewHidden(hidden) {
  viewHidden = !!hidden;
  if (!view || view.webContents.isDestroyed()) return;
  if (viewHidden) {
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  } else if (fullscreen && win && !win.isDestroyed()) {
    const [width, height] = win.getContentSize();
    setViewBounds({ x: 0, y: 0, width, height });
  } else {
    view.setBounds(viewBounds);
  }
}

// ----------------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('sp:new-instance', () => {
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const args = [app.getAppPath(), `--profile=dev-${id}`];
    // Preserve useful flags in dev.
    for (const arg of process.argv.slice(1)) {
      if (arg === '--no-sandbox') args.push(arg);
    }
    try {
      const child = spawn(process.execPath, args, {
        detached: true,
        stdio: 'ignore',
        env: process.env,
      });
      child.unref();
      log('info', `Spawned dev instance profile dev-${id}`);
      return { ok: true, profile: `dev-${id}` };
    } catch (err) {
      log('error', `Failed to spawn instance: ${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('sp:get-state', () => uiState());

  ipcMain.handle('sp:connect', (event, patch) => {
    if (patch && typeof patch === 'object') {
      settings = {
        ...settings,
        ...sanitizeSettingsPatch(patch),
      };
    }
    saveSettings();
    engine.updateSettings(engineSettings());
    engine.setLeaderMode(settings.leaderMode);
    engine.connect();
    scheduleUiState();
    return { ok: true };
  });

  ipcMain.handle('sp:disconnect', () => {
    engine.disconnect();
    scheduleUiState();
    return { ok: true };
  });

  ipcMain.handle('sp:resync', () => {
    engine.resync('manual');
    scheduleUiState();
    return { ok: true };
  });

  ipcMain.handle('sp:ready', (event, isReady) => {
    engine.sendReady(!!isReady);
    return { ok: true };
  });

  ipcMain.handle('sp:set-leader-mode', (event, enabled) => {
    settings.leaderMode = !!enabled;
    saveSettings();
    engine.setLeaderMode(settings.leaderMode);
    scheduleUiState();
    return { ok: true };
  });

  ipcMain.handle('sp:leader', (event, action, target) => {
    if (action === 'claim') engine.claimLeader();
    else if (action === 'pass') engine.passLeader(target);
    else if (action === 'release') engine.releaseLeader();
    scheduleUiState();
    return { ok: true };
  });

  ipcMain.handle('sp:navigate', (event, url) => ({ ok: navigate(url) }));

  ipcMain.handle('sp:nav-action', (event, action) => {
    if (!view) return { ok: false };
    const history = view.webContents.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    else if (action === 'forward' && history.canGoForward()) history.goForward();
    else if (action === 'reload') view.webContents.reload();
    else if (action === 'stop') view.webContents.stop();
    return { ok: true };
  });

  ipcMain.handle('sp:save-settings', (event, patch) => {
    if (patch && typeof patch === 'object') {
      settings = { ...settings, ...sanitizeSettingsPatch(patch) };
      saveSettings();
      scheduleUiState();
    }
    return { ok: true };
  });

  ipcMain.handle('sp:open-devtools', () => {
    if (view) view.webContents.openDevTools({ mode: 'detach' });
    return { ok: true };
  });

  ipcMain.handle('sp:chat-window:toggle', () => {
    toggleChatWindow();
    return chatWindowState();
  });
  ipcMain.handle('sp:chat-window:open', () => {
    createChatWindow();
    return chatWindowState();
  });
  ipcMain.handle('sp:chat-window:close', () => {
    closeChatWindow();
    return chatWindowState();
  });
  ipcMain.handle('sp:chat-window:state', () => chatWindowState());
  ipcMain.handle('sp:set-view-hidden', (event, hidden) => {
    setViewHidden(!!hidden);
    return { ok: true };
  });

  ipcMain.handle('sp:open-external', (event, url) => {
    const normalized = normalizeUrl(url);
    if (normalized) shell.openExternal(normalized).catch(() => {});
    return { ok: !!normalized };
  });

  ipcMain.handle('sp:chat:send', (event, text) => {
    const ok = engine ? engine.sendChat(text) : false;
    return { ok };
  });

  ipcMain.on('sp:layout', (event, bounds) => {
    if (!bounds || fullscreen) return;
    setViewBounds(bounds);
  });

  // ---- page preload messages

  ipcMain.on('sp:player:sample', (event, sample) => {
    if (!sample || !sample.frameKey) return;
    const frame = event.senderFrame;
    if (!frame) return;
    const existing = frames.get(sample.frameKey);
    frames.set(sample.frameKey, {
      frame,
      sample,
      lastSeen: Date.now(),
      isTop: !!sample.isTop,
    });
    if (!existing || existing.sample?.hasVideo !== sample.hasVideo) pickActiveFrame();
    if (sample.frameKey === activeFrameKey) engine.playerSample(sample);
    pruneFrames();
  });

  ipcMain.on('sp:player:action', (event, action, sample) => {
    if (!sample || sample.frameKey !== activeFrameKey) return;
    engine.playerAction(action, sample);
  });

  ipcMain.on('sp:player:gone', (event, frameKey) => {
    if (frameKey) frames.delete(frameKey);
    pickActiveFrame();
  });

  ipcMain.on('sp:player:blocked', () => {
    sendToUi('sp:toast', {
      kind: 'warn',
      message: 'The page blocked autoplay. Click the video once to enable synced playback.',
    });
  });

  ipcMain.on('sp:player:log', (event, level, message) => {
    if (typeof message === 'string') log(level || 'info', `[page] ${message}`);
  });
}

function sanitizeSettingsPatch(patch) {
  const out = {};
  if (typeof patch.host === 'string' && patch.host.trim()) out.host = patch.host.trim();
  if (patch.port !== undefined) {
    const port = Number(patch.port);
    if (Number.isInteger(port) && port > 0 && port < 65536) out.port = port;
  }
  if (patch.tls !== undefined) out.tls = !!patch.tls;
  if (typeof patch.room === 'string' && patch.room.trim()) out.room = patch.room.trim();
  if (typeof patch.username === 'string' && patch.username.trim()) out.username = patch.username.trim();
  if (typeof patch.password === 'string') out.password = patch.password;
  if (patch.rememberPassword !== undefined) out.rememberPassword = !!patch.rememberPassword;
  if (patch.leaderMode !== undefined) out.leaderMode = !!patch.leaderMode;
  if (patch.autoConnect !== undefined) out.autoConnect = !!patch.autoConnect;
  if (patch.sidebar !== undefined) out.sidebar = !!patch.sidebar;
  if (['light', 'dark', 'purple'].includes(patch.theme)) out.theme = patch.theme;
  return out;
}

// ----------------------------------------------------------------------- init

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

const profileArg = process.argv.find((a) => a.startsWith('--profile='));
const profileName = profileArg ? profileArg.slice('--profile='.length).replace(/[^a-zA-Z0-9_-]/g, '') : '';
if (profileName) {
  app.setPath('userData', path.join(app.getPath('appData'), 'syncplay-client-profiles', profileName));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    loadSettings();
    initBlocker();
    engine = new SyncplayEngine({ settings: engineSettings() });
    engine.setLeaderMode(settings.leaderMode);

    engine.on('state', () => scheduleUiState());
    engine.on('log', ({ level, message }) => log(level, message));
    engine.on('chat', (msg) => {
      sendToUi('sp:chat', msg);
      if (!msg || !msg.local) markChatUnread();
    });
    engine.on('apply', (payload) => {
      if (!sendToActiveFrame('sp:player:apply', payload)) {
        log('warn', 'No active video to apply sync to');
      }
    });

    registerIpc();
    createWindow();
    createChatDotWindow();

    setInterval(pruneFrames, 4000);
    setInterval(scheduleUiState, 1000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    if (engine) engine.disconnect();
    saveSettings();
  });
}
