import { mountThree, unmountThree, resizeThree, setThreeTheme } from './three-stage.mjs';

(() => {
  'use strict';

  const api = window.syncplay;
  const $ = (id) => document.getElementById(id);
  const $$ = (sel) => document.querySelectorAll(sel);    const els = {
    back: $('nav-back'),
    forward: $('nav-forward'),
    reload: $('nav-reload'),
    navClear: $('nav-clear'),
    urlForm: $('url-form'),
    urlInput: $('url-input'),
    statusPill: $('status-pill'),
    statusDrift: $('status-drift'),
    settingsBtn: $('btn-settings'),
    settingsPanel: $('settings-panel'),
    settingsClose: $('btn-settings-close'),
    themeOptions: Array.from(document.querySelectorAll('.theme-option')),
    chatWindowBtn: $('btn-chat-window'),
    connect: $('btn-connect'),
    disconnect: $('btn-disconnect'),
    ready: $('btn-ready'),
    resync: $('btn-resync'),
    host: $('cfg-host'),
    port: $('cfg-port'),
    tls: $('cfg-tls'),
    room: $('cfg-room'),
    user: $('cfg-user'),
    pass: $('cfg-pass'),
    remember: $('cfg-remember'),
    auto: $('cfg-auto'),
    leaderMode: $('cfg-leader-mode'),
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
    sidebar: $('sidebar'),
    sidebarToggle: $('btn-sidebar'),
    railBtn: $('btn-rail'),
    stageEmpty: $('stage-empty'),
    stageThree: $('stage-three'),
    chatOverlay: $('chat-overlay'),
    newInstance: $('btn-new-instance'),
    gauge: $('drift-gauge'),
    gaugeNeedle: $('gauge-needle'),
    gaugeValue: $('gauge-value'),
    sparkLine: $('spark-line'),
    sparkDot: $('spark-dot'),
    sparkNow: $('spark-now'),
    sparkMin: $('spark-min'),
    resizer: $('sidebar-resizer'),
  };

  let latest = null;
  let configDirty = false;
  let passwordEdited = false;
  let usersSignature = '\0';
  let threeHideTimer = null;

  let threeMounted = false;
  const tryMountThree = async () => {
    if (threeMounted) return;
    const el = els.stageThree;
    if (!el) return;
    try { mountThree(el); threeMounted = true; } catch (err) { console.error('[three-stage] mount failed', err); }
  };
  const tryUnmountThree = async () => {
    if (!threeMounted) return;
    try { unmountThree(); } catch {}
    threeMounted = false;
  };
  const tryResizeThree = async () => { if (threeMounted) try { resizeThree(); } catch {} };
  const startThreeAutoHide = () => { clearTimeout(threeHideTimer); };
  const resetThreeAutoHide = () => { clearTimeout(threeHideTimer); startThreeAutoHide(); };
  const stopThreeAutoHide = () => { clearTimeout(threeHideTimer); };
  let lastErrorShown = '';
  let toastTimer = null;
  let railState = false;
  let rttBuffer = [];
  let lastRttTime = 0;

  function setText(el, value) {
    if (!el) return;
    const text = value == null ? '' : String(value);
    if (el.textContent !== text) el.textContent = text;
  }

  function fmtTime(seconds) {
    if (!Number.isFinite(seconds)) return '\u2014';
    const sign = seconds < 0 ? '-' : '';
    const s = Math.abs(Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${sign}${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
    return `${sign}${m}:${String(sec).padStart(2,'0')}`;
  }

  function fmtMs(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '\u2014';
    return `${Math.round(seconds * 1000)} ms`;
  }

  function fmtDrift(drift) {
    if (!Number.isFinite(drift)) return '\u2014';
    const sign = drift > 0 ? '+' : '';
    return `${sign}${drift.toFixed(2)} s`;
  }

  function showToast(message, kind = 'warn') {
    if (!message) return;
    els.toast.textContent = message;
    els.toast.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (els.toast) els.toast.classList.add('hidden');
    }, 9000);
  }

  function logLine(level, message) {
    const line = document.createElement('div');
    line.className = 'line';
    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = new Date().toLocaleTimeString([], { hour12: false });
    const body = document.createElement('span');
    body.className = level === 'warn' || level === 'error' ? level : '';
    body.textContent = message;
    line.append(ts, body);
    els.log.appendChild(line);
    while (els.log.childNodes.length > 300) els.log.removeChild(els.log.firstChild);
    els.log.scrollTop = els.log.scrollHeight;
  }

  // ---------- Status chip (5-state segmented machine) ----------
  function computeStatus(engine) {
    if (!engine) return 'idle';
    if (engine.lastError) return 'error';
    if (engine.stalled) return 'error';
    if (engine.status === 'connecting' || engine.status === 'reconnecting') return 'loading';
    if (engine.logged) return 'connected';
    if (engine.connected) return 'loading';
    return 'idle';
  }

  function setStatus(engine) {
    const pill = els.statusPill;
    if (!pill) return;
    const textEl = pill.querySelector('.status-text');
    const state = computeStatus(engine);
    let text = 'Offline';

    if (!engine) {
    } else if (engine.lastError && !engine.connected) {
      text = 'Error';
    } else if (engine.status === 'connecting' || engine.status === 'reconnecting') {
      text = engine.status === 'reconnecting' ? 'Reconnecting' : 'Connecting';
    } else if (engine.logged) {
      text = 'Connected';
    } else if (engine.connected) {
      text = 'Handshaking';
    }

    pill.className = 'status-chip';
    pill.dataset.state = state;
    if (textEl) textEl.textContent = text;

    if (els.statusDrift) {
      const drift = engine?.stats?.decision?.drift;
      if (Number.isFinite(drift) && engine?.logged && Math.abs(drift) < 0.06) {
        const sign = drift > 0 ? '+' : '';
        els.statusDrift.textContent = `${sign}${drift.toFixed(2)}s`;
      } else {
        els.statusDrift.textContent = '';
      }
    }
  }

  // ---------- Drift gauge + RTT sparkline ----------
  function updateMeters(engine) {
    const gauge = els.gauge;
    if (!gauge) return;

    const drift = Number.isFinite(engine?.stats?.decision?.drift) ? engine.stats.decision.drift : null;
    const rtt = engine?.ping?.rtt;

    const ramp = 0.5;
    if (drift == null || !Number.isFinite(drift)) {
      gauge.dataset.sync = 'off';
      setText(els.gaugeValue, '\u2014');
      if (els.gaugeNeedle) els.gaugeNeedle.setAttribute('transform', 'rotate(0 60 74)');
    } else {
      const clamped = Math.max(-1, Math.min(1, drift / ramp));
      const angle = clamped * 90;
      if (Math.abs(drift) < 0.06) gauge.dataset.sync = 'on';
      else if (Math.abs(drift) < 0.25) gauge.dataset.sync = 'warn';
      else gauge.dataset.sync = 'off';

      const sign = drift < 0 ? '-' : (drift > 0 ? '+' : '');
      setText(els.gaugeValue, `${sign}${Math.abs(drift).toFixed(2)}`);
      if (els.gaugeNeedle) {
        els.gaugeNeedle.setAttribute('transform', `rotate(${angle} 60 74)`);
      }
    }

    // RTT sparkline
    if (Number.isFinite(rtt) && rtt > 0 && rtt < 10000) {
      const now = Date.now();
      if (now - lastRttTime > 900) {
        rttBuffer.push(rtt);
        lastRttTime = now;
        if (rttBuffer.length > 60) rttBuffer.shift();
        drawSpark();
      }
      setText(els.sparkNow, `${Math.round(rtt*1000)} ms`);
    } else {
      setText(els.sparkNow, '\u2014');
    }
  }

  function drawSpark() {
    const polyline = els.sparkLine;
    const dot = els.sparkDot;
    if (!polyline || !dot) return;
    const n = rttBuffer.length;
    if (n === 0) {
      polyline.setAttribute('points', '');
      dot.setAttribute('cx', '-10');
      dot.setAttribute('cy', '-10');
      return;
    }
    let max = 20;
    for (let i = 0; i < n; i++) { if (rttBuffer[i] > max) max = rttBuffer[i]; }
    const W = 100, H = 34;
    let pts = '';
    for (let i = 0; i < n; i++) {
      const x = (i / Math.max(1, n - 1)) * W;
      const y = H - 2 - ((rttBuffer[i] - 0) / Math.max(max, 1)) * (H - 4);
      pts += `${x.toFixed(2)},${y.toFixed(2)} `;
    }
    polyline.setAttribute('points', pts.trim());
    const last = rttBuffer[n - 1];
    const lx = ((n - 1) / Math.max(1, n - 1)) * W;
    const ly = H - 2 - ((last - 0) / Math.max(max, 1)) * (H - 4);
    dot.setAttribute('cx', lx.toFixed(2));
    dot.setAttribute('cy', ly.toFixed(2));

    let min = 99999;
    for (let i = 0; i < n; i++) { if (rttBuffer[i] < min) min = rttBuffer[i]; }
    setText(els.sparkMin, min > 99998 ? '\u2014' : `${Math.round(min*1000)} ms`);
  }

  // ---------- Users / leader / file ----------
  function renderUsers(engine) {
    const users = (engine && engine.users) || [];
    const sig = JSON.stringify(users.map(u => [u.name, u.isReady, u.isMe, u.file && u.file.name]));
    if (sig === usersSignature) return;
    usersSignature = sig;
    els.users.replaceChildren();
    if (!engine || !engine.logged) {
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'Not connected.';
      els.users.appendChild(p);
      return;
    }
    if (users.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'No users in room.';
      els.users.appendChild(p);
      return;
    }
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'user-row';
      const dot = document.createElement('span');
      dot.className = 'user-dot ' + (u.isReady === true ? 'ready' : u.isReady === false ? 'not-ready' : '');
      const name = document.createElement('span');
      name.className = 'user-name';
      name.textContent = u.name + (u.isMe ? ' (you)' : '');
      row.append(dot, name);
      if (engine.leader && engine.leader === u.name) {
        const badge = document.createElement('span');
        badge.className = 'user-badge';
        badge.textContent = 'leader';
        row.appendChild(badge);
      }
      const meta = document.createElement('span');
      meta.className = 'user-meta';
      meta.textContent = u.file ? u.file.name : '';
      row.appendChild(meta);
      els.users.appendChild(row);
    }
  }

  function renderLeader(engine) {
    const logged = !!(engine && engine.logged);
    const leaderMode = !!(engine && engine.leaderMode);
    const isLeader = logged && leaderMode && engine.leader === engine.settings.username;
    els.claim.disabled = !logged || !leaderMode || isLeader;
    els.release.disabled = !isLeader;
    els.passBtn.disabled = !isLeader;
    els.leaderTarget.disabled = !isLeader;

    const users = (engine && engine.users) || [];
    const others = users.filter(u => !u.isMe).map(u => u.name);
    const current = els.leaderTarget.value;
    els.leaderTarget.replaceChildren();
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = others.length ? 'Pass to\u2026' : 'No other users';
    els.leaderTarget.appendChild(ph);
    for (const name of others) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      els.leaderTarget.appendChild(opt);
    }
    if (others.includes(current)) els.leaderTarget.value = current;
  }

  function renderFile(engine) {
    const local = engine && engine.local;
    const file = engine && engine.file;
    const navUrl = latest && latest.nav ? latest.nav.url : '';

    // A video element exists and has meaningful playback state.
    const videoPresent =
      local &&
      (local.readyState != null ? local.readyState >= 2 : true) &&
      (!local.paused || local.position > 0);

    const src = local && local.src;
    const identifyingName =
      local && (local.title || src || 'web-video');

    if (!local || !videoPresent) {
      setText(els.fileName, 'No video detected');
      els.fileBadge.classList.add('hidden');
      return;
    }

    // We have a video, but the server has not yet announced a file name.
    // Show the best available identification (page title / src / nav url).
    const shownName =
      (local.title || src || navUrl || 'Video').slice(0, 120);
    const dur = local.duration && local.duration > 0
      ? ` \u00B7 ${fmtTime(local.duration)}`
      : '';
    setText(els.fileName, `${shownName}${dur}`);

    // Badge: show when the server-announced file name differs from ours.
    const serverFile = file && file.name;
    if (serverFile && serverFile !== local.title && serverFile !== src) {
      els.fileBadge.classList.remove('hidden');
      els.fileBadge.textContent = 'different file';
    } else {
      els.fileBadge.classList.add('hidden');
    }
  }

  function renderEngine(engine) {
    setStatus(engine);
    const logged = !!(engine && engine.logged);
    const connected = !!(engine && engine.connected);
    const me = (engine?.users || []).find((u) => u.isMe);

    els.connect.disabled = connected || engine?.status === 'connecting';
    els.disconnect.disabled = !connected && engine?.status !== 'connecting' && engine?.status !== 'reconnecting';
    els.ready.disabled = !logged;
    els.resync.disabled = !logged;
    els.ready.textContent = me && me.isReady ? 'Unready' : 'Ready';
    els.ready.classList.toggle('btn-primary', !!(me && me.isReady));
    els.ready.classList.toggle('btn-ghost', !(me && me.isReady));

    setText(els.roomName, engine?.room || '\u2014');
    renderUsers(engine);
    renderLeader(engine);
    renderFile(engine);

    const local = engine?.local;
    const global = engine?.global;
    setText(els.statLocal, local ? fmtTime(local.position) + (local.paused ? ' \u23F8' : '') : '\u2014');
    setText(els.statGlobal, global ? fmtTime(global.position) + (global.paused ? ' \u23F8' : '') : '\u2014');

    const decision = engine?.stats?.decision || { type: 'none', drift: 0 };
    setText(els.statDrift, fmtDrift(decision.drift));
    setText(els.statAction, decision.type === 'none' ? '\u2014' : decision.type);
    setText(els.statRtt, fmtMs(engine?.ping?.rtt));
    setText(els.statFd, fmtMs(engine?.ping?.fd));
    setText(els.statSeeks, engine?.stats?.seeks ?? 0);
    setText(els.statNudges, engine?.stats?.nudges ?? 0);

    const ab = latest?.adblock;
    setText(els.statAdblock, ab ? String(ab.blocked || 0) : '\u2014');
    setText(els.statAdblockEngine, ab ? (ab.enabled ? (ab.engine || 'on') : 'off') : '\u2014');
    els.stallNote.classList.toggle('hidden', !engine?.stalled);

    if (logged) {
      const leaderText = engine.leader ? ` \u00B7 leader: ${engine.leader}` : '';
      setText(els.footerStatus, `${engine.settings.username} in \u201C${engine.room}\u201D on ${engine.settings.host}:${engine.settings.port}${leaderText}`);
      resetThreeAutoHide();
    } else if (engine?.status === 'reconnecting') {
      setText(els.footerStatus, 'Reconnecting\u2026');
      resetThreeAutoHide();
    } else if (engine?.status === 'connecting') {
      setText(els.footerStatus, 'Connecting\u2026');
      resetThreeAutoHide();
    } else {
      setText(els.footerStatus, 'Idle');
    }

    const error = engine?.lastError || '';
    setText(els.footerError, error);
    if (error && error !== lastErrorShown) {
      lastErrorShown = error;
      showToast(error, 'error');
    }

    updateMeters(engine);
  }

  let chatSignature = '';
  let lastLiveAppendKey = '';
  let chatOverlayReady = false;
  let chatOverlayLastKey = '';

  function chatAppendKey(msg) {
    if (!msg) return '';
    const t = typeof msg.at === 'number' ? Math.round(msg.at / 1000) : 0;
    return `${msg.from||''}|${msg.text||''}|${t}`;
  }

  function pushChatOverlay(msg) {
    const el = els.chatOverlay;
    if (!el || !msg || !msg.text) return;
    const line = document.createElement('div');
    line.className = 'chat-overlay-msg';
    const name = document.createElement('span');
    name.className = 'chat-overlay-name';
    name.textContent = (msg.from || 'unknown') + ':';
    const text = document.createElement('span');
    text.className = 'chat-overlay-text';
    text.textContent = msg.text || '';
    line.append(name, text);
    el.appendChild(line);
    while (el.childNodes.length > 6) el.removeChild(el.firstChild);
    setTimeout(() => {
      line.classList.add('fading');
      setTimeout(() => { if (line.parentNode) line.parentNode.removeChild(line); }, 260);
    }, 5000);
  }

  function renderChat(engine) {
    if (!engine) return;
    const msgs = engine.chat || [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const sig = msgs.length + ':' + (last ? last.at + last.text + last.from : '');
    if (sig === chatSignature) return;

    // Overlay: push only new messages after initial sync
    if (!chatOverlayReady) {
      chatOverlayReady = true;
      chatOverlayLastKey = last ? chatAppendKey(last) : '';
    } else if (msgs.length) {
      let startIdx = -1;
      if (chatOverlayLastKey) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (chatAppendKey(msgs[i]) === chatOverlayLastKey) { startIdx = i + 1; break; }
        }
      }
      if (startIdx === -1) startIdx = Math.max(0, msgs.length - 1); // conservative on trim/miss
      for (let i = startIdx; i < msgs.length; i++) pushChatOverlay(msgs[i]);
      chatOverlayLastKey = chatAppendKey(msgs[msgs.length - 1]);
    }

    chatSignature = sig;
    els.chatLog.replaceChildren();
    for (const m of msgs.slice(-100)) {
      const line = document.createElement('div');
      line.className = 'chat-line' + (m.local ? ' me' : '');
      const time = document.createElement('span');
      time.className = 'time';
      const d = new Date(m.at || Date.now());
      time.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = (m.from || 'unknown') + ':';
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = m.text || '';
      line.append(time, who, text);
      els.chatLog.appendChild(line);
    }
    setText(els.chatCount, String(msgs.length));
    els.chatLog.scrollTop = els.chatLog.scrollHeight;
  }

  // Fast-path: append immediately for responsiveness, with dedupe.
  function appendLiveChat(msg) {
    if (!msg) return;
    const key = chatAppendKey(msg);
    if (key && key === chatOverlayLastKey) return;
    // Append to sidebar log
    if (els.chatLog) {
      const empty = els.chatLog.querySelector('.empty-note');
      if (empty) empty.remove();
      const line = document.createElement('div');
      line.className = 'chat-line' + (msg.local ? ' me' : '');
      const time = document.createElement('span');
      time.className = 'time';
      const d = new Date(msg.at || Date.now());
      time.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = (msg.from || 'unknown') + ':';
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = msg.text || '';
      line.append(time, who, text);
      els.chatLog.appendChild(line);
      while (els.chatLog.childNodes.length > 200) els.chatLog.removeChild(els.chatLog.firstChild);
      els.chatLog.scrollTop = els.chatLog.scrollHeight;
      const count = Number((els.chatCount && els.chatCount.textContent) || '0') || 0;
      setText(els.chatCount, String(count + 1));
    }
    // Overlay
    if (chatOverlayReady) {
      pushChatOverlay(msg);
      chatOverlayLastKey = key;
    }
    // Keep renderChat from redoing full work if state arrives with same last msg
    // (it will still correct on next real change).
  }

  function renderNav(nav) {
    if (!nav) return;
    els.back.disabled = !nav.canGoBack;
    els.forward.disabled = !nav.canGoForward;
    els.reload.disabled = !nav.url;
    if (els.navClear) els.navClear.disabled = !nav.url;
    els.external.disabled = !nav.url;
    if (document.activeElement !== els.urlInput) {
      els.urlInput.value = nav.url || '';
    }
    const empty = els.stageEmpty;
    if (empty) {
      empty.dataset.playing = nav.url ? 'true' : '';
    }
    if (nav.url) void tryUnmountThree();
    else void tryMountThree();
  }

  function applyState(state) {
    latest = state;
    syncConfigFromState(state);
    renderNav(state.nav);
    if (state.settings && state.settings.sidebar === false) els.sidebar.classList.add('hidden');
    else els.sidebar.classList.remove('hidden');
    renderEngine(state.engine);
    renderChat(state.engine);
    pushLayout();
    if (state.engine && state.engine.logged && state.engine.connected) {
      startThreeAutoHide();
    } else {
      stopThreeAutoHide();
    }
  }

  // ---------- Tabs ----------
  function activateTab(name, viaRail) {
    $$('.tab[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === name);
      b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false');
    });
    $$('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${name}`);
    });
    if (viaRail && els.sidebar.dataset.rail === 'true') {
      els.sidebar.dataset.rail = 'false';
      railState = false;
      els.railBtn.setAttribute('aria-expanded', 'true');
      els.railBtn.title = 'Collapse to rail';
    }
    pushLayout();
  }

  $$('.tab[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  // ---------- Layout ----------
  let layoutFrame = null;
  function pushLayout() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = null;
      if (!els.slot) return;
      const rect = els.slot.getBoundingClientRect();
      api.layout({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    });
  }
  new ResizeObserver(pushLayout).observe(els.slot);
  window.addEventListener('resize', () => {
    pushLayout();
    drawSpark();
    void tryResizeThree();
  });

  // ---------- Sidebar resize ----------
  (function () {
    let active = false, startX = 0, startW = 0, min = 280, max = 420;
    function begin(e) {
      if (e.button !== 0) return;
      active = true;
      startX = (e.offsetX != null) ? e.offsetX : e.clientX;
      startW = els.sidebar.offsetWidth;
      els.sidebar.classList.add('resizing');
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', end);
      document.body.style.userSelect = 'none';
    }
    function move(e) {
      if (!active) return;
      const w = Math.max(min, Math.min(max, startW + (e.clientX - startX)));
      els.sidebar.style.width = w + 'px';
      els.sidebar.style.flexBasis = w + 'px';
      pushLayout();
    }
    function end() {
      if (!active) return;
      active = false;
      els.sidebar.classList.remove('resizing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', end);
      document.body.style.userSelect = '';
      try {
        localStorage.setItem('syncplay.sidebarW', els.sidebar.style.width);
      } catch (_) {}
    }
    if (els.resizer) els.resizer.addEventListener('mousedown', begin);
    try {
      const saved = localStorage.getItem('syncplay.sidebarW');
      if (saved) {
        const w = parseInt(saved, 10);
        if (w >= min && w <= max) {
          els.sidebar.style.width = w + 'px';
          els.sidebar.style.flexBasis = w + 'px';
        }
      }
    } catch (_) {}
  })();

  // ---------- Sidebar rail ----------
  function toggleRail() {
    railState = !railState;
    els.sidebar.dataset.rail = railState ? 'true' : 'false';
    els.railBtn.setAttribute('aria-expanded', String(!railState));
    els.railBtn.title = railState ? 'Expand panel' : 'Collapse to rail';
    if (els.railBtn.querySelector('svg')) {
      els.railBtn.querySelector('svg').style.transform = railState ? 'rotate(180deg)' : '';
    }
    pushLayout();
  }
  if (els.railBtn) els.railBtn.addEventListener('click', toggleRail);
  if (els.sidebarToggle) {
    els.sidebarToggle.addEventListener('click', () => {
      els.sidebar.classList.toggle('hidden');
      api.saveSettings({ sidebar: !els.sidebar.classList.contains('hidden') });
      pushLayout();
    });
  }

  // ---------- Marks / config ----------
  function markDirty() { configDirty = true; }
  for (const id of ['host','port','tls','room','user','pass','remember','auto','leaderMode']) {
    const el = els[id];
    if (!el) continue;
    const evt = el.type === 'checkbox' ? 'change' : 'input';
    el.addEventListener(evt, markDirty);
  }
  els.pass.addEventListener('input', () => { passwordEdited = true; });

  function configFromUi() {
    return {
      host: els.host.value.trim() || 'syncplay.pl',
      port: Number(els.port.value) || 8999,
      tls: els.tls.checked,
      room: els.room.value.trim() || 'syncplay-web',
      username: els.user.value.trim() || ('user-' + Math.random().toString(36).slice(2, 8)),
      rememberPassword: els.remember.checked,
      autoConnect: els.auto.checked,
      leaderMode: els.leaderMode.checked,
      password: passwordEdited ? els.pass.value : undefined,
    };
  }

  function syncConfigFromState(state) {
    if (!state || !state.settings) return;
    if (configDirty) return;
    const s = state.settings;
    if (els.host) els.host.value = s.host || '';
    if (els.port) els.port.value = String(s.port || 8999);
    if (els.tls) els.tls.checked = s.tls !== false;
    if (els.room) els.room.value = s.room || '';
    if (els.user) els.user.value = s.username || '';
    if (els.remember) els.remember.checked = !!s.rememberPassword;
    if (els.auto) els.auto.checked = s.autoConnect !== false;
    if (els.leaderMode) els.leaderMode.checked = !!s.leaderMode;
    if (s.theme) applyTheme(s.theme);
    if (!passwordEdited && els.pass) els.pass.value = '';
  }
  function normalizeTheme(theme) {
    return ['dark', 'light', 'purple'].includes(theme) ? theme : 'purple';
  }
  function applyTheme(theme) {
    const t = normalizeTheme(theme);
    const current = document.documentElement.dataset.theme;
    if (current === t) return;
    document.documentElement.dataset.theme = t;
    try { setThreeTheme(t === 'purple' ? 'purple' : 'green'); } catch {}
  }
  async function setTheme(theme) {
    const t = normalizeTheme(theme);
    applyTheme(t);
    try { updateThemeButtons(); } catch {}
    try { await api.saveSettings({ theme: t }); } catch (err) { logLine('error', `Failed to save theme: ${err.message || err}`); }
  }

  // ---------- Actions ----------
  if (els.urlForm) {
    els.urlForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const url = els.urlInput.value.trim();
      if (url) api.navigate(url);
    });
  }
  if (els.back) els.back.addEventListener('click', () => api.navAction('back'));
  if (els.forward) els.forward.addEventListener('click', () => api.navAction('forward'));
  if (els.reload) els.reload.addEventListener('click', () => api.navAction('reload'));
  if (els.navClear) els.navClear.addEventListener('click', () => api.navigate('about:blank'));

  if (els.connect) {
    els.connect.addEventListener('click', async () => {
      const cfg = configFromUi();
      configDirty = false;
      passwordEdited = false;
      await api.connect(cfg);
    });
  }
  if (els.disconnect) els.disconnect.addEventListener('click', () => api.disconnect());
  if (els.ready) {
    els.ready.addEventListener('click', () => {
      const me = latest?.engine?.users?.find((u) => u.isMe);
      api.ready(!(me && me.isReady));
    });
  }
  if (els.resync) els.resync.addEventListener('click', () => api.resync());

  if (els.claim) els.claim.addEventListener('click', () => api.leader('claim'));
  if (els.release) els.release.addEventListener('click', () => api.leader('release'));
  if (els.passBtn) {
    els.passBtn.addEventListener('click', () => {
      const target = els.leaderTarget.value;
      if (target) api.leader('pass', target);
    });
  }
  if (els.leaderMode) {
    els.leaderMode.addEventListener('change', async () => {
      await api.setLeaderMode(els.leaderMode.checked);
    });
  }
  if (els.auto) els.auto.addEventListener('change', () => api.saveSettings({ autoConnect: els.auto.checked }));
  if (els.remember) els.remember.addEventListener('change', () => api.saveSettings({ rememberPassword: els.remember.checked }));

  if (els.clearLog) els.clearLog.addEventListener('click', () => { els.log.replaceChildren(); });
  if (els.devtools) els.devtools.addEventListener('click', () => api.openDevTools());
  if (els.external) {
    els.external.addEventListener('click', () => {
      const url = latest?.nav?.url || els.urlInput.value.trim();
      if (url) api.openExternal(url);
    });
  }

  if (els.chatForm) {
    els.chatForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = els.chatInput.value.trim();
      if (!text) return;
      els.chatInput.value = '';
      const r = await api.chatSend(text);
      if (!r || !r.ok) showToast('Chat not sent (not connected?)', 'error');
    });
  }

  if (els.newInstance) {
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
  }

  // ---------- Settings panel ----------
  function isSettingsOpen() {
    return !!(els.settingsPanel && !els.settingsPanel.classList.contains('hidden'));
  }
  function updateThemeButtons() {
    const current = normalizeTheme(document.documentElement.dataset.theme);
    (els.themeOptions || []).forEach((btn) => {
      const active = btn.dataset.theme === current;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  function openSettings() {
    if (!els.settingsPanel) return;
    updateThemeButtons();
    els.settingsPanel.classList.remove('hidden');
    els.settingsPanel.setAttribute('aria-hidden', 'false');
    try { api.setViewHidden(true); } catch {}
  }
  function closeSettings() {
    if (!els.settingsPanel) return;
    els.settingsPanel.classList.add('hidden');
    els.settingsPanel.setAttribute('aria-hidden', 'true');
    try { api.setViewHidden(false); } catch {}
  }
  function toggleSettings() {
    if (isSettingsOpen()) closeSettings(); else openSettings();
  }

  if (els.settingsBtn) els.settingsBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleSettings(); });
  if (els.settingsClose) els.settingsClose.addEventListener('click', (e) => { e.stopPropagation(); closeSettings(); });
  if (els.settingsPanel) {
    els.settingsPanel.addEventListener('click', (e) => {
      if (e.target === els.settingsPanel) closeSettings();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isSettingsOpen()) {
      e.preventDefault();
      closeSettings();
    }
  });

  (els.themeOptions || []).forEach((btn) => {
    btn.addEventListener('click', async () => {
      const t = btn.dataset.theme;
      if (!t) return;
      await setTheme(t);
      updateThemeButtons();
    });
  });

  function updateChatWindowBtn(open) {
    if (!els.chatWindowBtn) return;
    els.chatWindowBtn.textContent = open ? 'Close' : 'Open';
    els.chatWindowBtn.classList.toggle('btn-primary', !!open);
    els.chatWindowBtn.classList.toggle('btn-ghost', !open);
  }
  if (els.chatWindowBtn) {
    els.chatWindowBtn.addEventListener('click', async () => {
      try {
        const res = await api.chatWindowToggle();
        updateChatWindowBtn(!!(res && res.open));
      } catch {}
    });
  }
  if (api.onChatWindowState) {
    api.onChatWindowState((s) => updateChatWindowBtn(!!(s && s.open)));
  }
  if (api.chatWindowState) {
    api.chatWindowState().then((s) => updateChatWindowBtn(!!(s && s.open))).catch(() => {});
  }

  // ---------- Global keys ----------
  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target && (target === els.urlInput ||
        target === els.chatInput || target === els.leaderTarget)) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = (event.key || '').toLowerCase();
    if (ctrl && key === 'l') {
      event.preventDefault();
      if (els.urlInput) { els.urlInput.focus(); els.urlInput.select(); }
    }
  });

  api.onState(applyState);
  api.onNav(renderNav);
  api.onLog(({ level, message }) => logLine(level, message));
  api.onChat((msg) => {
    if (!msg) return;
    appendLiveChat(msg);
  });
  api.onToast(({ kind, message }) => showToast(message, kind));    api.onFullscreen(() => { pushLayout(); });
  window.addEventListener('resize', () => { pushLayout(); drawSpark(); });
  api.onFocusUrl(() => {
    if (els.urlInput) { els.urlInput.focus(); els.urlInput.select(); }
  });

  api.getState().then((state) => {
    applyState(state);
    applyTheme((state && state.settings ? state.settings.theme : null) || 'purple');
  }).catch((err) => {
    logLine('error', `Failed to load state: ${err.message || err}`);
    applyTheme('purple');
  });
})();
