(() => {
  'use strict';
  const api = window.syncplay;
  const dot = document.getElementById('dot');
  const badge = document.getElementById('badge');

  function render(state) {
    const unread = Math.max(0, Number((state && state.unread) || 0));
    if (unread > 0) {
      badge.textContent = unread > 9 ? '9+' : String(unread);
      badge.classList.add('show');
      dot.title = `Open chat (${unread} new)`;
    } else {
      badge.textContent = '';
      badge.classList.remove('show');
      dot.title = 'Open chat';
    }
  }

  dot.addEventListener('click', async () => {
    try { await api.chatWindowToggle(); } catch {}
  });

  if (api.onChatUnread) api.onChatUnread(render);
})();
