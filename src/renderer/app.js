'use strict';

/* global window, document, ResizeObserver */

const api = window.syncplay;
const $ = (id) => document.getElementById(id);

const els = {
  back: $('btn-back'),
  forward: $('btn-forward'),
  reload: $('btn-reload'),
  urlForm: $('url-form'),
  urlInput: $('url-input'),
  statusPill: $('status-pill'),
  sidebar: $('sidebar'),
  sidebarToggle: $('btn-sidebar'),
  newInstance: $('btn-new-instance'),
  host: $('cfg-host'),
  port: $('cfg-port'),
  tls: $('cfg-tls'),
  room: $('cfg-room'),
  user: $('cfg-user'),
  pass: $('cfg-pass'),
  remember: $('cfg-remember'),
  auto: $('cfg-auto'),
  leaderMode: $('cfg-leader-mode'),
  connect: $('btn-connect'),
  ready: $('btn-ready'),
  resync: $('btn-resync'),
  users: $('users'),
  roomName: $('room-name'),
  claim: $('btn-claim'),
  release: $('btn-release'),
  leaderTarget: $('leader-target'),
  passBtn: $('btn-pass'),
  fileBadge: $('file-badge'),
  fileName: $('file-name'),
  statLocal: $('stat-local'),
  statGlobal: $('stat-global'),
  statDrift: $('stat-drift'),
  statAction: $('stat-action'),
  statRtt: $('stat-rtt'),
  statFd: $('stat-fd'),
  statSeeks: $('stat-seeks'),
  statNudges: $('stat-nudges'),
  statAdblock: $('stat-adblock'),
  statAdblockEngine: $('stat-adblock-engine'),
  stallNote: $('stall-note'),
  chatLog: $('chat-log'),
  chatForm: $('chat-form'),
  chatInput: $('chat-input'),
  chatCount: $('chat-count'),
  log: $('log'),
  clearLog: $('btn-clear-log'),
  devtools: $('btn-devtools'),
  footerStatus: $('footer-status'),
  footerError: $('footer-error'),
  external: $('btn-external'),
  toast: $('toast'),
  slot: $('view-slot'),
};

let latest = null;
let configDirty = false;
let passwordEdited = false;
let usersSignature = '';
let leaderSignature = '';
let toastTimer = null;
let lastErrorShown = '';
let lastNavUrl = '';

// ------------------------------------------------------------------- helpers

function setText(el, text) {
  if (!el) return;
  const value = String(text);
  if (el.textContent !== value) el.textContent = value;
}

function fmtTime(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

function fmtMs(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  return `${Math.round(seconds * 1000)} ms`;
}

function fmtDrift(drift) {
  if (!Number.isFinite(drift)) return '—';
  return `${drift >= 0 ? '+' : ''}${drift.toFixed(2)} s`;
}

function logLine(level, message) {
  const row = document.createElement('div');
  row.className = 'line';

  const ts = document.createElement('span');
  ts.className = 'ts';
  const date = new Date();
  ts.textContent = date.toTimeString().slice(0, 8);

  const text = document.createElement('span');
  text.className = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info';
  text.textContent = String(message);

  row.append(ts, text);
  els.log.appendChild(row);
  while (els.log.childElementCount > 400) els.log.removeChild(els.log.firstElementChild);
  els.log.scrollTop = els.log.scrollHeight;
}

function showToast(message, kind = 'warn') {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  els.toast.style.background = kind === 'error' ? '#3a1010' : '#3a2a08';
  els.toast.style.borderColor = kind === 'error' ? '#7a1a1a' : '#7a5a10';
  els.toast.style.color = kind === 'error' ? '#fecaca' : '#fde68a';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 9000);
}

// -------------------------------------------------------------------- layout

let layoutFrame = null;
function pushLayout() {
  if (layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = null;
    const rect = els.slot.getBoundingClientRect();
    api.layout({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  });
}

new ResizeObserver(pushLayout).observe(els.slot);
window.addEventListener('resize', pushLayout);

// ---------------------------------------------------------------- config UI

function markDirty() {
  configDirty = true;
}

for (const el of [els.host, els.port, els.tls, els.room, els.user, els.pass, els.remember, els.auto, els.leaderMode]) {
  el.addEventListener('input', () => {
    if (el === els.pass) passwordEdited = true;
    markDirty();
  });
  el.addEventListener('change', markDirty);
}

function readConfig() {
  const patch = {
    host: els.host.value.trim(),
    port: Number(els.port.value) || 8999,
    tls: els.tls.checked,
    room: els.room.value.trim(),
    username: els.user.value.trim(),
    rememberPassword: els.remember.checked,
    autoConnect: els.auto.checked,
    leaderMode: els.leaderMode.checked,
  };
  if (els.pass.value !== '' || passwordEdited) patch.password = els.pass.value;
  return patch;
}

function syncConfigFromState(state) {
  if (!state || !state.settings || configDirty) return;
  const s = state.settings;
  els.host.value = s.host || '';
  els.port.value = String(s.port || 8999);
  els.tls.checked = s.tls !== false;
  els.room.value = s.room || '';
  els.user.value = s.username || '';
  els.remember.checked = !!s.rememberPassword;
  els.auto.checked = s.autoConnect !== false;
  els.leaderMode.checked = !!s.leaderMode;
  if (s.password === '***') {
    if (!els.pass.value) els.pass.placeholder = '(saved)';
  } else {
    els.pass.value = '';
    els.pass.placeholder = '(optional)';
  }
}

els.connect.addEventListener('click', async () => {
  const state = latest && latest.engine;
  if (state && (state.logged || state.status === 'connecting' || state.status === 'reconnecting')) {
    await api.disconnect();
    return;
  }
  const patch = readConfig();
  if (!patch.host) return showToast('Enter a Syncplay server host.', 'error');
  if (!patch.room) return showToast('Enter a room name.', 'error');
  if (!patch.username) return showToast('Enter a username.', 'error');
  configDirty = false;
  await api.connect(patch);
});

for (const el of [els.host, els.port, els.room, els.user, els.pass]) {
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      els.connect.click();
    }
  });
}

els.leaderMode.addEventListener('change', async () => {
  await api.setLeaderMode(els.leaderMode.checked);
});

els.auto.addEventListener('change', () => api.saveSettings({ autoConnect: els.auto.checked }));
els.remember.addEventListener('change', () => api.saveSettings({ rememberPassword: els.remember.checked }));

els.ready.addEventListener('click', async () => {
  const me = latest && latest.engine && latest.engine.users.find((u) => u.isMe);
  await api.ready(!(me && me.isReady));
});

els.resync.addEventListener('click', () => api.resync());

els.claim.addEventListener('click', () => api.leader('claim'));
els.release.addEventListener('click', () => api.leader('release'));
els.passBtn.addEventListener('click', () => {
  const target = els.leaderTarget.value;
  if (target) api.leader('pass', target);
});

els.sidebarToggle.addEventListener('click', () => {
  els.sidebar.classList.toggle('hidden');
  api.saveSettings({ sidebar: !els.sidebar.classList.contains('hidden') });
  pushLayout();
});

els.clearLog.addEventListener('click', () => {
  els.log.replaceChildren();
});

els.devtools.addEventListener('click', () => api.openDevTools());
els.chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = els.chatInput.value.trim();
  if (!text) return;
  els.chatInput.value = '';
  const r = await api.chatSend(text);
  if (!r || !r.ok) showToast('Chat not sent (not connected?)', 'error');
});
els.newInstance.addEventListener('click', async () => {
  els.newInstance.disabled = true;
  try {
    const result = await api.newInstance();
    if (result && result.ok) showToast(`Opened new instance (${result.profile})`, 'warn');
    else showToast(`Failed to open instance: ${(result && result.error) || 'unknown'}`, 'error');
  } catch (err) {
    showToast(`New instance failed: ${err.message || err}`, 'error');
  } finally {
    setTimeout(() => { els.newInstance.disabled = false; }, 1000);
  }
});

els.external.addEventListener('click', () => {
  if (latest && latest.nav && latest.nav.url) api.openExternal(latest.nav.url);
});

// ---------------------------------------------------------------------- nav

els.urlForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = els.urlInput.value.trim();
  if (!value) return;
  const result = await api.navigate(value);
  if (!result || !result.ok) showToast('Only http(s) URLs are allowed.', 'error');
});

els.back.addEventListener('click', () => api.navAction('back'));
els.forward.addEventListener('click', () => api.navAction('forward'));
els.reload.addEventListener('click', () => api.navAction('reload'));

function renderNav(nav) {
  if (!nav) return;
  lastNavUrl = nav.url || '';
  if (document.activeElement !== els.urlInput && nav.url && nav.url !== els.urlInput.value) {
    els.urlInput.value = nav.url;
  }
  els.back.disabled = !nav.canGoBack;
  els.forward.disabled = !nav.canGoForward;
  els.external.disabled = !/^https?:/i.test(lastNavUrl);
}

// -------------------------------------------------------------------- status

function connectionState(engine) {
  if (!engine) return { cls: 'idle', label: 'offline' };
  if (engine.logged) return { cls: 'online', label: 'synced' };
  if (engine.status === 'reconnecting') return { cls: 'reconnecting', label: 'reconnecting' };
  if (engine.status === 'connecting') return { cls: 'connecting', label: 'connecting' };
  if (engine.lastError) return { cls: 'error', label: 'error' };
  return { cls: 'idle', label: 'offline' };
}

function renderUsers(engine) {
  const users = engine.users || [];
  const signature = users
    .map((u) => `${u.name}|${u.isReady}|${u.controller}|${u.isMe}|${engine.leader === u.name}|${u.file ? u.file.name : ''}`)
    .join('::');
  if (signature === usersSignature) return;
  usersSignature = signature;

  els.users.replaceChildren();
  if (!users.length) {
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = engine.logged ? 'No users in this room yet.' : 'Not connected.';
    els.users.appendChild(p);
    return;
  }

  const sorted = [...users].sort((a, b) => (a.isMe ? -1 : b.isMe ? 1 : a.name.localeCompare(b.name)));
  for (const user of sorted) {
    const row = document.createElement('div');
    row.className = 'user' + (user.isMe ? ' me' : '') + (user.isReady ? ' ready' : '');
    row.title = user.file
      ? `${user.name}: ${user.file.name} (${Math.round(user.file.duration || 0)}s)`
      : user.name;

    const dot = document.createElement('span');
    dot.className = 'dot';

    const name = document.createElement('span');
    name.className = 'uname';
    name.textContent = user.name + (user.isMe ? ' (you)' : '');

    row.append(dot, name);

    if (engine.leader === user.name) {
      const crown = document.createElement('span');
      crown.className = 'crown';
      crown.textContent = '♛';
      crown.title = 'Leader';
      row.appendChild(crown);
    }

    if (user.file && user.file.name) {
      const file = document.createElement('span');
      file.className = 'ufile';
      file.textContent = user.file.name;
      row.appendChild(file);
    }

    els.users.appendChild(row);
  }
}

function renderLeader(engine) {
  const users = engine.users || [];
  const others = users.filter((u) => !u.isMe).map((u) => u.name);
  const signature = `${engine.leaderMode}|${engine.leader}|${others.join(',')}|${engine.logged}`;
  if (signature !== leaderSignature) {
    leaderSignature = signature;

    const current = els.leaderTarget.value;
    els.leaderTarget.replaceChildren();
    for (const name of others) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      els.leaderTarget.appendChild(option);
    }
    if (others.includes(current)) els.leaderTarget.value = current;
  }

  const isLeader = !!engine.leader && engine.leader === engine.settings.username;
  const enabled = engine.logged && engine.leaderMode;
  els.claim.disabled = !enabled || isLeader;
  els.release.disabled = !enabled || !isLeader;
  els.leaderTarget.disabled = !enabled || !isLeader || others.length === 0;
  els.passBtn.disabled = els.leaderTarget.disabled;
}

function renderFile(engine) {
  const myFile = engine.file || (engine.users.find((u) => u.isMe) || {}).file || null;
  if (myFile && myFile.name) {
    setText(els.fileName, `${myFile.name} · ${fmtTime(myFile.duration)}`);
    els.fileName.classList.remove('muted');
  } else {
    setText(els.fileName, 'No video detected');
    els.fileName.classList.add('muted');
  }

  const otherFiles = engine.users.filter((u) => !u.isMe && u.file && u.file.name);
  let mismatch = false;
  if (myFile && myFile.name && otherFiles.length) {
    mismatch = otherFiles.some((u) => u.file.name !== myFile.name);
  }
  els.fileBadge.classList.toggle('hidden', !mismatch);
  if (mismatch) {
    els.fileBadge.title = 'Other users report a different file:\n' +
      otherFiles.map((u) => `${u.name}: ${u.file.name}`).join('\n');
  }
}

function renderEngine(engine) {
  if (!engine) return;

  const state = connectionState(engine);
  els.statusPill.className = `pill ${state.cls}`;
  setText(els.statusPill, state.label);

  const busy = engine.logged || engine.status === 'connecting' || engine.status === 'reconnecting';
  els.connect.textContent = busy ? 'Disconnect' : 'Connect';
  els.ready.disabled = !engine.logged;
  els.resync.disabled = !engine.logged;

  const me = engine.users.find((u) => u.isMe);
  els.ready.textContent = me && me.isReady ? 'Unready' : 'Ready';
  els.ready.classList.toggle('primary', !!(me && me.isReady));

  setText(els.roomName, engine.logged ? engine.room : '—');
  renderUsers(engine);
  renderLeader(engine);
  renderFile(engine);

  const local = engine.local;
  const global = engine.global;
  setText(els.statLocal, local ? fmtTime(local.position) + (local.paused ? ' ⏸' : '') : '—');
  setText(els.statGlobal, global ? fmtTime(global.position) + (global.paused ? ' ⏸' : '') : '—');

  const decision = engine.stats.decision || { type: 'none', drift: 0 };
  setText(els.statDrift, fmtDrift(decision.drift));
  setText(els.statAction, decision.type === 'none' ? '—' : decision.type);
  setText(els.statRtt, fmtMs(engine.ping.rtt));
  setText(els.statFd, fmtMs(engine.ping.fd));
  setText(els.statSeeks, engine.stats.seeks);
  setText(els.statNudges, engine.stats.nudges);
  const ab = latest && latest.adblock ? latest.adblock : null;
  setText(els.statAdblock, ab ? String(ab.blocked || 0) : '—');
  setText(els.statAdblockEngine, ab ? (ab.enabled ? (ab.engine || 'on') : 'off') : '—');
  els.stallNote.classList.toggle('hidden', !engine.stalled);

  if (engine.logged) {
    const leaderText = engine.leader ? ` · leader: ${engine.leader}` : '';
    setText(els.footerStatus, `${engine.settings.username} in "${engine.room}" on ${engine.settings.host}:${engine.settings.port}${leaderText}`);
  } else if (engine.status === 'reconnecting') {
    setText(els.footerStatus, 'Reconnecting…');
  } else if (engine.status === 'connecting') {
    setText(els.footerStatus, 'Connecting…');
  } else {
    setText(els.footerStatus, 'Idle');
  }

  const error = engine.lastError || '';
  setText(els.footerError, error);
  if (error && error !== lastErrorShown) {
    lastErrorShown = error;
    showToast(error, 'error');
  }
}

let chatSignature = '';

function renderChat(engine) {
  if (!engine) return;
  const msgs = engine.chat || [];
  const sig = msgs.length + ':' + (msgs.length ? msgs[msgs.length - 1].at + msgs[msgs.length - 1].text : '');
  if (sig === chatSignature) return;
  chatSignature = sig;
  els.chatLog.replaceChildren();
  for (const m of msgs.slice(-100)) {
    const line = document.createElement('div');
    line.className = 'chat-line' + (m.local ? ' me' : '');
    const time = document.createElement('span');
    time.className = 'time';
    const d = new Date(m.at || Date.now());
    time.textContent = d.toTimeString().slice(0, 5);
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = (m.from || 'unknown') + ':';
    const text = document.createElement('span');
    text.textContent = m.text || '';
    line.append(time, who, text);
    els.chatLog.appendChild(line);
  }
  setText(els.chatCount, String(msgs.length));
  els.chatLog.scrollTop = els.chatLog.scrollHeight;
}

function applyState(state) {
  latest = state;
  syncConfigFromState(state);
  renderNav(state.nav);
  if (state.settings && state.settings.sidebar === false) els.sidebar.classList.add('hidden');
  renderEngine(state.engine);
  renderChat(state.engine);
  pushLayout();
}

// ---------------------------------------------------------------- subscribe

api.onState(applyState);
api.onNav(renderNav);
api.onLog(({ level, message }) => logLine(level, message));
api.onChat((msg) => {
  // state update will render; ensure scroll on live chat
  if (latest && latest.engine) {
    chatSignature = '';
    renderChat({ ...latest.engine, chat: [...(latest.engine.chat || []), msg] });
  }
});
api.onToast(({ kind, message }) => showToast(message, kind));
api.onFullscreen(() => pushLayout());
api.onFocusUrl(() => {
  els.urlInput.focus();
  els.urlInput.select();
});

window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    els.urlInput.focus();
    els.urlInput.select();
  }
});

api.getState().then(applyState).catch((err) => {
  logLine('error', `Could not load initial state: ${err.message}`);
});

logLine('info', 'Syncplay Web Client ready. Load a video page, then connect.');
