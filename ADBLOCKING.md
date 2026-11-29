# Ad Blocking Guide

This app includes built-in network ad/tracker blocking for the embedded webview, plus an optional local unpacked-extension path for advanced users.

> **Important:** No ad blocker is perfect. Banner ads, first-party ads, and in-stream video ads (especially YouTube) can still appear depending on filter coverage, site changes, and player behavior.

## What’s enabled by default

### 1) Ghostery adblocker (built in)

- **Engine:** `@ghostery/adblocker-electron` using `ElectronBlocker.fromPrebuiltFull(...)`
- **Cache:** `userData/adblock-engine-full.bin` (reused across launches)
- **Scope:** enabled on the embedded webview session (`WebContentsView` session)
- **Stats:** blocked/allowed counters are tracked and exposed in the app UI/state
- **Startup behavior:** initial navigation waits for blocker/extension init with a 4s cap to avoid a race where the first page loads before blocking is attached

Relevant code:
- `src/main/main.js` — `initBlocker()`, `enableBlockerForSession()`, `initBuiltinExtension()`
- `package.json` — `@ghostery/adblocker-electron`, `cross-fetch`

### 2) Cosmetic fallback (built in)

A conservative fallback is injected by `src/preload/page-preload.js` in the webview:
- Injects a small CSS rule set (`#sp-adblock-css`) to hide common ad containers/selectors
- Periodically purges known ad iframes (e.g. doubleclick/googlesyndication/taboola/outbrain)
- Runs every 2 seconds to catch dynamically inserted ads

This is intentionally conservative to reduce breakage, but it cannot cover every site/ad format.

## Optional: load a local unpacked extension

The app can load an unpacked Chromium extension from disk (for testing/advanced use). Extensions are **not bundled** and `extensions/` is gitignored.

### Lookup order

`src/main/main.js` checks these paths:

1. `SYNCPLAY_EXTENSION_PATH` (environment variable, absolute or app-relative path you provide)
2. `extensions/uBlock0.chromium` (in app path)
3. `extensions/ubol` (in app path)
4. `extensions/uBlock0.chromium` (in process resources path)
5. `extensions/ubol` (in process resources path)

The first directory containing `manifest.json` is loaded via `session.extensions.loadExtension(...)`.

### uBlock Origin MV2 (local test, not committed)

Tested as partially working on Electron 45. MV2 is deprecated and Electron extension support is incomplete, but it can improve network/cosmetic blocking in some cases.

```bash
cd /home/kisa/syncplay-client
mkdir -p extensions
curl -sL "https://github.com/gorhill/uBlock/releases/download/1.77.2/uBlock0_1.77.2.chromium.zip" -o /tmp/ubo.zip
rm -rf extensions/uBlock0.chromium
unzip -q -o /tmp/ubo.zip -d extensions/
npm start
```

You should see a log line similar to:

```text
Loaded extension: uBlock Origin (...)
```

#### Notes / caveats

- **MV2 deprecation warnings** are expected.
- Some permissions may be reported as unknown/unsupported in Electron (e.g. `contextMenus`, `privacy`, `webNavigation`).
- Behavior may vary by site and Electron version.
- **License:** uBlock Origin is GPL. Do **not** bundle or redistribute it in packaged builds unless you fully comply with its license obligations.

### Custom extension path

You can point to any unpacked extension directory containing `manifest.json`:

```bash
SYNCPLAY_EXTENSION_PATH=/absolute/path/to/unpacked-extension npm start
```

## Verifying ad blocking

### In the app

- Check the app log for:
  - `Adblocker ready (full lists)`
  - `Adblocker enabled for webview session`
  - `Loaded extension: ...` (if using an unpacked extension)
- Check adblock stats/counters in the UI (blocked/allowed/engine) if visible in your build.

### Manual checks

- Visit a page with known ad/tracker requests and confirm blocked counts increase.
- Compare behavior with/without extension by renaming/removing `extensions/uBlock0.chromium`.
- If you suspect startup race issues, reload the page after launch.

## Limitations

- **In-stream video ads** (e.g. YouTube) are difficult and may not be reliably blocked.
- **First-party/ad-server-same-domain ads** can bypass simple rules.
- **Cosmetic hiding** can break layouts or miss site-specific ad containers.
- **Electron extension support** is partial; not all Chromium extension APIs behave the same.
- **DRM/proprietary players** are out of scope for sync and may have separate ad behavior.

## Troubleshooting

### "Adblocker unavailable: ..."
- Check network on first run (prebuilt lists may need download).
- Check write access to Electron `userData` (cache file path: `adblock-engine-full.bin`).
- Restart the app; cache will be reused after successful creation.

### Extension not loading
- Confirm the path contains `manifest.json`.
- Check app logs for `Extension load failed (...)`.
- Try the explicit `SYNCPLAY_EXTENSION_PATH`.
- Remember `extensions/` is gitignored; it won’t exist on fresh clones.

### Ads still visible
- Reload the page (some ads load before filters attach on first navigation in edge cases).
- Try the optional uBlock Origin MV2 local test.
- Some ads are in-stream, script-injected, or same-origin and may require site-specific handling.

## Security & privacy notes

- The webview is sandboxed with context isolation; the app denies most permissions (fullscreen allowed as needed).
- Adblock runs locally in-app; no telemetry/auto-update is added by this project.
- Only install/load extensions you trust. Unpacked extensions have powerful capabilities.
