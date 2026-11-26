'use strict';

/**
 * Player adapter preload for the embedded web view.
 *
 * Runs in every frame (isolated world, DOM access, no page-script access).
 * Responsibilities:
 *   - pick the page's primary <video>, re-attach when sites replace it
 *   - report position/paused/buffering/duration/rate at ~4 Hz
 *   - report user play/pause/seek actions
 *   - apply remote playstate behind a short "remote" guard so nothing echoes
 *
 * This file must stay self-contained: sandboxed preloads cannot require
 * local modules.
 */

const { ipcRenderer } = require('electron');

const FRAME_KEY = Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
const SAMPLE_INTERVAL_MS = 250;
const REMOTE_GUARD_MS = 900;
const SEEK_GUARD_MS = 3000;
const RESCAN_MS = 1200;

let video = null;
let buffering = false;
let remoteGuardUntil = 0;
let ignoreSeekUntil = 0;
let lastSentAt = 0;
let scanTimer = null;
let sampleTimer = null;
let observer = null;
let scanQueued = false;

function isTopFrame() {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

function videoArea(el) {
  try {
    const rect = el.getBoundingClientRect();
    return Math.max(0, rect.width) * Math.max(0, rect.height);
  } catch {
    return 0;
  }
}

function seekableEnd(el) {
  try {
    if (!el.seekable || !el.seekable.length) return 0;
    let end = 0;
    for (let i = 0; i < el.seekable.length; i += 1) end = Math.max(end, el.seekable.end(i));
    return end;
  } catch {
    return 0;
  }
}

function pickVideo() {
  let best = null;
  let bestScore = -1;
  for (const el of document.querySelectorAll('video')) {
    const area = videoArea(el);
    // Ignore tiny decorative/hidden elements unless nothing else exists.
    if (area < 10000 && el.readyState < 2) continue;
    let score = area / 100000;
    if (!el.paused) score += 10;
    if (el.readyState >= 2) score += 3;
    if (Number.isFinite(el.duration) && el.duration > 0) score += 1;
    if (el.currentSrc) score += 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function makeSample() {
  const el = video;
  const title = (document.title || '').trim();
  const src = el ? el.currentSrc || el.src || '' : '';
  const sEnd = el ? seekableEnd(el) : 0;
  const duration = el && Number.isFinite(el.duration) ? el.duration : 0;
  return {
    frameKey: FRAME_KEY,
    isTop: isTopFrame(),
    hasVideo: !!el,
    position: el ? el.currentTime : 0,
    paused: el ? el.paused : true,
    // A media element with a duration but no seekable range cannot be synced
    // by seeking; treat it like buffering so we never drag the room to it.
    buffering: el
      ? buffering || el.readyState < 3 || el.seeking || (duration > 0 && sEnd === 0)
      : false,
    readyState: el ? el.readyState : 0,
    duration,
    seekableEnd: sEnd,
    rate: el ? el.playbackRate : 1,
    ended: el ? el.ended : false,
    src,
    title,
    area: el ? videoArea(el) : 0,
    href: location.href,
    mediaKey: (location.href.split('#')[0] || '') + '|' + src,
    at: Date.now(),
  };
}

function sendSample(force = false) {
  if (!video) return;
  const now = Date.now();
  if (!force && now - lastSentAt < 100) return;
  lastSentAt = now;
  try {
    ipcRenderer.send('sp:player:sample', makeSample());
  } catch {
    /* window is going away */
  }
}

function sendAction(type) {
  if (!video) return;
  try {
    ipcRenderer.send('sp:player:action', type, makeSample());
  } catch {
    /* ignore */
  }
}

function detach() {
  if (!video) return;
  for (const name of EVENTS) video.removeEventListener(name, onMediaEvent, true);
  video = null;
  buffering = false;
}

const EVENTS = [
  'play',
  'pause',
  'seeked',
  'waiting',
  'playing',
  'canplay',
  'loadedmetadata',
  'durationchange',
  'ratechange',
  'ended',
  'emptied',
];

function attach(el) {
  if (el === video) return;
  detach();
  if (!el) {
    try {
      ipcRenderer.send('sp:player:gone', FRAME_KEY);
    } catch {
      /* ignore */
    }
    return;
  }
  video = el;
  buffering = el.readyState < 3;
  for (const name of EVENTS) el.addEventListener(name, onMediaEvent, true);
  sendSample(true);
}

function onMediaEvent(event) {
  if (event.target !== video) return;
  const type = event.type;

  if (type === 'waiting') buffering = true;
  else if (type === 'playing' || type === 'canplay') buffering = false;
  else if (type === 'emptied') {
    // Source changed / element torn down; re-pick on the next scan.
    detach();
    scheduleScan();
    return;
  }

  const guarded = Date.now() < remoteGuardUntil;
  if (!guarded) {
    if (type === 'play') sendAction('play');
    else if (type === 'pause') sendAction('pause');
    else if (type === 'seeked' && Date.now() > ignoreSeekUntil) sendAction('seek');
  }

  if (type === 'loadedmetadata' || type === 'durationchange') sendSample(true);
  else sendSample(true);
}

function applyRemote(payload) {
  if (!payload) return;
  if (!video) attach(pickVideo());
  if (!video) return;
  const el = video;

  remoteGuardUntil = Date.now() + REMOTE_GUARD_MS;

  if (typeof payload.position === 'number' && Number.isFinite(payload.position)) {
    const target = Math.max(0, payload.position);
    const diff = Math.abs(el.currentTime - target);
    const sEnd = seekableEnd(el);
    const canSeek = sEnd > 0 && target <= sEnd + 0.5;
    if ((payload.force || diff > 0.25) && canSeek) {
      ignoreSeekUntil = Date.now() + SEEK_GUARD_MS;
      try {
        el.currentTime = target;
      } catch {
        /* some players reject seeks while loading */
      }
    } else if (!canSeek) {
      try {
        ipcRenderer.send('sp:player:log', 'info', 'Remote seek skipped: media is not seekable yet');
      } catch {
        /* ignore */
      }
    }
  }

  if (typeof payload.paused === 'boolean') {
    if (payload.paused) {
      if (!el.paused) {
        try {
          el.pause();
        } catch {
          /* ignore */
        }
      }
    } else if (el.paused) {
      const result = el.play();
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
            try {
              ipcRenderer.send('sp:player:blocked');
            } catch {
              /* ignore */
            }
          }
        });
      }
    }
  }

  if (typeof payload.rate === 'number' && payload.rate > 0 && payload.rate <= 2) {
    if (Math.abs(el.playbackRate - payload.rate) > 0.001) {
      try {
        el.playbackRate = payload.rate;
      } catch {
        /* rate changes are best-effort */
      }
    }
  }

  sendSample(true);
}

function scheduleScan() {
  if (scanQueued) return;
  scanQueued = true;
  setTimeout(() => {
    scanQueued = false;
    attach(pickVideo());
  }, 300);
}

function start() {
  attach(pickVideo());

  sampleTimer = setInterval(() => {
    const found = pickVideo();
    if (found !== video) attach(found);
    sendSample();
  }, SAMPLE_INTERVAL_MS);

  scanTimer = setInterval(() => attach(pickVideo()), RESCAN_MS);

  try {
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
  } catch {
    /* ignore */
  }
}

ipcRenderer.on('sp:player:apply', (_event, payload) => {
  try {
    applyRemote(payload);
  } catch {
    /* never let a page break the adapter */
  }
});

window.addEventListener('pagehide', () => {
  clearInterval(sampleTimer);
  clearInterval(scanTimer);
  if (observer) observer.disconnect();
  try {
    ipcRenderer.send('sp:player:gone', FRAME_KEY);
  } catch {
    /* ignore */
  }
});

// ------------------------------------------------------------------- ad cosmetic fallback
// Ghostery handles network+cosmetic filtering, but some banner/DOM ads slip through.
// This is a conservative fallback for common ad containers.
const AD_CSS = `
  ins.adsbygoogle, .adsbygoogle, [data-ad-slot], [data-ad-client],
  iframe[src*="doubleclick.net"], iframe[src*="googlesyndication.com"],
  iframe[src*="googleadservices.com"], iframe[src*="adnxs.com"],
  iframe[src*="amazon-adsystem.com"], iframe[src*="taboola.com"],
  iframe[src*="outbrain.com"], iframe[src*="criteo"],
  .ad-banner, .ad_banner, .ad-container, .ad_container,
  .advertisement, .ad-wrapper, .ad_wrapper,
  [id*="google_ads"], [id^="ad-slot"], [id^="ad_slot"],
  [class^="ad-slot"], [class^="ad_slot"],
  [data-google-query-id], [aria-label="Advertisement"],
  ytd-display-ad-renderer, ytd-promoted-sparkles-web-renderer,
  ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer,
  #player-ads, #masthead-ad, .ytp-ad-module
  { display: none !important; }
`;

function injectAdCss() {
  try {
    if (document.getElementById('sp-adblock-css')) return;
    const style = document.createElement('style');
    style.id = 'sp-adblock-css';
    style.textContent = AD_CSS;
    (document.head || document.documentElement).appendChild(style);
  } catch { /* ignore */ }
}

function purgeAdIframes() {
  try {
    const selectors = [
      'iframe[src*="doubleclick"]', 'iframe[src*="googlesyndication"]',
      'iframe[src*="googleadservices"]', 'iframe[src*="adnxs"]',
      'iframe[src*="taboola"]', 'iframe[src*="outbrain"]',
    ].join(',');
    for (const el of document.querySelectorAll(selectors)) {
      if (el.dataset.spAdPurged) continue;
      el.dataset.spAdPurged = '1';
      el.remove();
    }
  } catch { /* ignore */ }
}

function startAdFallback() {
  injectAdCss();
  purgeAdIframes();
  setInterval(() => { injectAdCss(); purgeAdIframes(); }, 2000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { start(); startAdFallback(); }, { once: true });
} else {
  start();
  startAdFallback();
}
