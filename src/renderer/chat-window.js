(() => {
  'use strict';
  const api = window.syncplay;
  const $ = (id) => document.getElementById(id);
  const log = $('log');
  const form = $('form');
  const input = $('input');
  const send = $('send');
  const meta = $('meta');

  let chatSig = '';

  function esc(s) { return String(s ?? ''); }

  function render(state) {
    const engine = state && state.engine;
    const logged = !!(engine && engine.logged);
    const room = engine && engine.room ? engine.room : '';
    meta.textContent = logged ? `Connected · ${room}` : 'Not connected';
    send.disabled = !logged;
    input.disabled = !logged;

    const msgs = (engine && engine.chat) ? engine.chat : [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const sig = msgs.length + ':' + (last ? (last.at + '|' + last.from + '|' + last.text) : '');
    if (sig === chatSig) return;
    chatSig = sig;

    log.replaceChildren();
    if (!msgs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = logged ? 'No messages yet.' : 'Connect to a room to chat.';
      log.appendChild(empty);
      return;
    }
    for (const m of msgs.slice(-150)) {
      const line = document.createElement('div');
      line.className = 'line';
      const time = document.createElement('span');
      time.className = 'time';
      const d = new Date(m.at || Date.now());
      time.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = esc(m.from || 'unknown') + ':';
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = esc(m.text || '');
      line.append(time, who, text);
      log.appendChild(line);
    }
    log.scrollTop = log.scrollHeight;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try { await api.chatSend(text); } catch {}
  });

  if (api.onState) api.onState(render);
  if (api.onChat) api.onChat(() => { /* state update will render; fast-path no-op */ });
  if (api.getState) api.getState().then(render).catch(() => {});
})();
