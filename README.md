# Syncplay Web Client

A native desktop client that plays **web videos** (YouTube, streaming sites, plain
`<video>` pages) inside an embedded Chromium window and syncs them through a
**standard Syncplay server** over the normal Syncplay TCP protocol.

It is the native successor to the `syncplay-web` browser extension: no browser
extension, no WebSocket↔TCP bridge, no service worker, and no extension message
passing. The app speaks Syncplay directly and controls the page's video through a
small sandboxed preload adapter.

- **Ad/tracker blocking** is enabled in the embedded webview (`@ghostery/adblocker-electron`, cached engine in `userData`). See [ADBLOCKING.md](ADBLOCKING.md) for setup, optional local uBlock extension testing, and limitations.
- **Third-party notices/credits**: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependencies, fonts, assets, Syncplay/service notes, and release checklist.

```
┌──────────────────────────────────────────────────────────────┐
│ Syncplay Web Client (Electron)                               │
│                                                              │
│  ┌─────────────────────────────┐   ┌──────────────────────┐  │
│  │ Embedded Chromium view      │   │ Shell UI             │  │
│  │  website + <video>          │   │  URL bar, room panel │  │
│  │  page-preload adapter       │   │  users, stats, log   │  │
│  └──────────────┬──────────────┘   └──────────┬───────────┘  │
│                 │ IPC (allowlisted)           │              │
│  ┌──────────────▼──────────────────────────────▼───────────┐  │
│  │ Sync engine (Node)                                      │  │
│  │  Hello / Set / List / State / Error / Chat              │  │
│  │  ping RTT + forward delay, drift policy, ignore guard   │  │
│  └──────────────────────────┬──────────────────────────────┘  │
└─────────────────────────────┼────────────────────────────────┘
                              │ TCP (or TLS) JSON lines
                    ┌─────────▼─────────┐
                    │ Syncplay server   │
                    │ syncplay.pl:8995  │
                    └───────────────────┘
```

## Quick start

Requirements: Node.js 20+ and a desktop session.

```bash
cd syncplay-client
npm install
npm start
```

Defaults are pre-filled for the public server and a shared room:

| Setting  | Default             |
| -------- | ------------------- |
| Server   | `syncplay.pl`       |
| Port     | `8999`              |
| TLS      | on (STARTTLS)       |
| Room     | `syncplay-web`      |
| Username | `kisa`              |
| Auto-connect | on              |

1. Paste a video page URL (e.g. a YouTube video) and press **Go**.
2. Click **Connect** if auto-connect did not already connect.
3. Press play in the page. The client announces the file and starts reporting.
4. Your friend does the same with the **same server, room, and video page**.

Both clients can pause/play/seek; the room follows whoever acted last. Optional
**Leader mode** makes only one client's actions drive the room.

## Controls

- **Connect / Disconnect** — join or leave the room.
- **Ready / Unready** — Syncplay readiness flag (visible to other clients).
- **Resync** — force-seek to the room position (useful after a long buffer).
- **Leader mode** — optional, implemented with a hidden `__sw__:` chat message.
  Only this client family understands it; other Syncplay clients still sync
  normally, they just ignore the leader hint.
- **Open** — open the current page in your normal browser.
- `Ctrl+L` focus URL, `Ctrl+R`/`F5` reload, `Alt+←/→` history, `F11` fullscreen,
  `Ctrl+Shift+I` page DevTools.

## How the sync works

The engine implements the official Syncplay protocol subset used by desktop
clients:

- `Hello` with `version: 1.2.255`, `realversion: 1.7.7`, and feature flags.
- `List` on join; `Set` for room/user/file/ready; `State` every server tick plus
  immediately after local actions.
- Ping service: each `State` carries `clientLatencyCalculation`; the echoed
  timestamp and `serverRtt` produce an RTT and a smoothed forward-delay (`fd`).
  Remote playing positions are advanced by `fd` before being applied.
- `ignoringOnTheFly` counters prevent a client's own just-sent change from being
  re-applied when the server echoes it back.
- Drift policy while playing:
  - `|drift| > 1.0 s` → hard seek,
  - `0.12 s < |drift| ≤ 1.0 s` → playback-rate nudge (`0.95` if ahead, `1.05`
    if behind), reset to `1.0` once within `0.06 s`,
  - paused mismatch → pause/play (seek if drift is large).
- Buffering / stalled playback: the client **stops reporting playstate** instead
  of dragging the room backwards. It resyncs when playback resumes.
- Media without a seekable range (some servers/proxies) is treated as buffering
  until it becomes seekable, so repeated seeks cannot reset playback to zero.
- File identity is `document.title` (site suffixes trimmed) + duration, with
  `size: 0`. The UI warns when users report different file names.

## Security model

- The website runs in a `WebContentsView` with `sandbox: true`,
  `contextIsolation: true`, `nodeIntegration: false`, and `webviewTag: false`.
- The page preload only uses `ipcRenderer` and only talks over fixed channels.
- Navigation is restricted to `http:`/`https:`; `file:`, `javascript:`, and
  `<webview>` attachment are blocked. New windows are denied (the URL opens in
  the same view).
- Permission requests are denied except HTML fullscreen. Display capture is
  denied. Downloads use Chromium's normal flow.
- The shell UI has its own sandboxed preload with an allowlisted API.
- Settings live in the Electron `userData` directory. The password is stored in
  plaintext **only** if "Save pass" is checked; otherwise it stays in memory.

## Limitations / non-goals

- **DRM sites** (Netflix, Prime Video, etc.) are out of scope.
- **Site-specific players**: the generic adapter controls a `<video>` element.
  Most sites (YouTube included) expose one; custom canvas/DRM players may not.
- **Autoplay**: the app requests `no-user-gesture-required`, but a site can still
  block `play()`. The app shows a warning; click the video once.
- **File matching** is name+duration based, like Syncplay's own display. Two
  different pages with the same title and duration can collide.
- **No chat UI / playlists / managed rooms** yet. The engine parses chat only for
  the optional leader hint.
- **Live streams** may have no useful seekable range and therefore cannot be
  hard-synced.
- Public `syncplay.pl:8999` uses STARTTLS (official Syncplay behavior). The
  client negotiates STARTTLS on connect; certificate verification is on. For a
  plain-TCP server, uncheck TLS and set the appropriate port.

## Tests

```bash
npm test
```

The suite uses `node:test` and a local fake Syncplay server:

- handshake (`Hello`, `List`, file announcement),
- remote pause+seek applied to the player,
- rate nudge instead of seek for small drift,
- buffering client does not report playstate,
- ping/forward-delay math.

There is also a manual end-to-end harness used during development
(`/tmp/opencode/syncplay-e2e`): a Range-capable static server, a scripted fake
Syncplay server, and a second engine acting as another user. The real app was
verified to follow a second client's pause at 60 s and play at 65 s with ~0 ms
drift on localhost.

## Packaging

```bash
npm run pack   # unpacked app in dist/
npm run dist   # AppImage / NSIS / DMG, depending on the host
```

`electron-builder` is configured in `package.json`. Icons are in `build/`.

## Layout

```
src/main/main.js        Electron host, layout, navigation, IPC, frame routing
src/main/engine.js      Syncplay protocol + drift engine (pure Node, tested)
src/preload/page-preload.js   page adapter (video detection, apply, sampling)
src/preload/ui-preload.js     shell UI allowlisted API
src/renderer/           shell UI (HTML/CSS/JS, no framework)
test/                   fake server + protocol/drift tests
```

## Troubleshooting

- **"ECONNREFUSED" / timeout** — server/port unreachable, firewall, or the server
  requires TLS on another port.
- **Connected but no sync** — make sure both users are in the same room and the
  page has a `<video>` (the sidebar shows the detected file and "No video
  detected" otherwise).
- **"different file" badge** — titles/durations differ. Open the same URL; some
  sites add suffixes or personalized titles.
- **Playback keeps snapping back** — the media is probably not seekable
  (`video.seekable` empty). Check the page's server supports HTTP Range requests.
- **Nothing happens on play** — autoplay was blocked; click the video once.
- **Wrong video picked** — pages with ads/preview videos: the adapter prefers the
  largest playing video, but close/stop the ad and it will re-pick.

## Why a native client instead of the extension?

The extension path was: page → content script → background service worker → WS
bridge → TCP → Syncplay server. Each boundary adds latency and jitter, and the
service worker's lifecycle makes timing worse. This client removes the bridge and
the extension messaging, talks TCP directly, runs the page with background
throttling disabled, and can use playback-rate nudges before hard seeks.
