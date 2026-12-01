'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel) {
  return (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('syncplay', {
  getState: () => ipcRenderer.invoke('sp:get-state'),
  connect: (settings) => ipcRenderer.invoke('sp:connect', settings),
  disconnect: () => ipcRenderer.invoke('sp:disconnect'),
  resync: () => ipcRenderer.invoke('sp:resync'),
  ready: (isReady) => ipcRenderer.invoke('sp:ready', isReady),
  setLeaderMode: (enabled) => ipcRenderer.invoke('sp:set-leader-mode', enabled),
  leader: (action, target) => ipcRenderer.invoke('sp:leader', action, target),
  navigate: (url) => ipcRenderer.invoke('sp:navigate', url),
  navAction: (action) => ipcRenderer.invoke('sp:nav-action', action),
  saveSettings: (patch) => ipcRenderer.invoke('sp:save-settings', patch),
  openDevTools: () => ipcRenderer.invoke('sp:open-devtools'),
  openExternal: (url) => ipcRenderer.invoke('sp:open-external', url),
  newInstance: () => ipcRenderer.invoke('sp:new-instance'),
  chatSend: (text) => ipcRenderer.invoke('sp:chat:send', text),
  chatWindowToggle: () => ipcRenderer.invoke('sp:chat-window:toggle'),
  chatWindowOpen: () => ipcRenderer.invoke('sp:chat-window:open'),
  chatWindowClose: () => ipcRenderer.invoke('sp:chat-window:close'),
  chatWindowState: () => ipcRenderer.invoke('sp:chat-window:state'),
  setViewHidden: (hidden) => ipcRenderer.invoke('sp:set-view-hidden', !!hidden),
  layout: (bounds) => ipcRenderer.send('sp:layout', bounds),
  onState: subscribe('sp:state'),
  onLog: subscribe('sp:log'),
  onChat: subscribe('sp:chat'),
  onNav: subscribe('sp:nav'),
  onToast: subscribe('sp:toast'),
  onFullscreen: subscribe('sp:fullscreen'),
  onFocusUrl: subscribe('sp:focus-url'),
  onChatWindowState: subscribe('sp:chat-window-state'),
  onChatUnread: subscribe('sp:chat-unread'),
});
