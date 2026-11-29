# Third-Party Notices and Credits

This document inventories third-party software, assets, services, protocols, and inspirations used by **Syncplay Web Client**.

> **Not legal advice.** This is a transparency/attribution inventory for maintainers and redistributors. License obligations depend on how you distribute the app (source, unpacked dir, AppImage/NSIS/DMG, modified binaries, bundled extensions, etc.). Verify before public release.

## 1) Project license status

- `package.json` declares `"license": "MIT"` and `"private": true`.
- **No root `LICENSE` file is present in the repo.** Before distributing, add a root `LICENSE` matching the intended license and copyright holder.
- Review the Syncplay name/branding: this is an independent Syncplay-compatible client, not the official Syncplay desktop app.

## 2) Runtime dependencies (npm)

Direct runtime dependencies from `package.json`:

| Package | Version | License | Upstream | Notes |
|---|---:|---|---|---|
| `@ghostery/adblocker-electron` | 2.20.3 | MPL-2.0 | https://github.com/ghostery/adblocker | Network ad/tracker blocking in Electron webview session. |
| `cross-fetch` | 4.1.0 | MIT | https://github.com/lquixada/cross-fetch | Fetch implementation used by adblocker initialization. |
| `three` | 0.187.0 | MIT | https://github.com/mrdoob/three.js | 3D stage/background scene. |

### Production transitive dependencies (installed)

These packages were present in `node_modules` as production transitive deps at audit time. Regenerate with `npm ls --omit=dev --all`.

| Package | Version | License | Upstream |
|---|---:|---|---|
| `@ghostery/adblocker` | 2.20.3 | MPL-2.0 | https://github.com/ghostery/adblocker |
| `@ghostery/adblocker-content` | 2.20.3 | MPL-2.0 | https://github.com/ghostery/adblocker |
| `@ghostery/adblocker-electron-preload` | 2.20.3 | MPL-2.0 | https://github.com/ghostery/adblocker |
| `@ghostery/adblocker-extended-selectors` | 2.20.3 | MPL-2.0 | https://github.com/ghostery/adblocker |
| `@ghostery/url-parser` | 1.3.1 | MPL-2.0 | https://github.com/ghostery/url-parser |
| `@remusao/guess-url-type` | 2.1.0 | MPL-2.0 | https://github.com/remusao/mono |
| `@remusao/small` | 2.1.0 | MPL-2.0 | https://github.com/remusao/mono |
| `@remusao/smaz` | 2.2.0 | MPL-2.0 | https://github.com/remusao/mono |
| `@remusao/smaz-compress` | 2.2.0 | MPL-2.0 | https://github.com/remusao/mono |
| `@remusao/smaz-decompress` | 2.2.0 | MPL-2.0 | https://github.com/remusao/mono |
| `@remusao/trie` | 2.1.0 | MPL-2.0 | https://github.com/remusao/mono |
| `tldts-core` | 7.6.1 | MIT | https://github.com/remusao/tldts |
| `tldts-experimental` | 7.6.1 | MIT | https://github.com/remusao/tldts |

Other packages may appear in the full install tree depending on platform/optional deps (e.g. `node-fetch`, `undici`, `whatwg-url`, etc.). For redistribution, generate a full SBOM/license report from the exact build:

```bash
cd /home/kisa/syncplay-client
npm ls --omit=dev --all
npx --yes license-checker --production --json > /tmp/syncplay-prod-licenses.json
```

## 3) Development / build dependencies (not app runtime)

| Package | Version | License | Upstream | Notes |
|---|---:|---|---|---|
| `electron` | 45.5.0 | MIT | https://github.com/electron/electron | Dev/runtime framework; packaged distributions include Electron, Chromium, Node.js, and their third-party licenses. |
| `electron-builder` | 26.18.0 | MIT | https://github.com/electron-userland/electron-builder | Packaging tool. |
| `esbuild` | 0.28.2 | MIT | https://github.com/evanw/esbuild | Renderer bundler. |

Electron/Chromium/Node third-party notices are normally included in packaged outputs (e.g. `LICENSE.electron.txt`, `LICENSES.chromium.html`).

## 4) Fonts (bundled in repo/app)

Fonts are bundled locally in `src/renderer/fonts/` and referenced by `src/renderer/fonts/fonts.css`. No font CDN is used at runtime. See `design/FONTS.md` for design rationale.

| Font | Weights / Subsets | License | Source / Designer | License file |
|---|---|---|---|---|
| Geist | 400, 500, 600; latin, latin-ext | SIL OFL 1.1 | Vercel — https://vercel.com/font | `src/renderer/fonts/OFL-geist.txt` |
| Space Grotesk | 600; latin, latin-ext | SIL OFL 1.1 | Florian Karsten — https://floriankarsten.com/space-grotesk | `src/renderer/fonts/OFL-spacegrotesk.txt` |
| JetBrains Mono | 400, 500; latin, latin-ext | SIL OFL 1.1 | JetBrains — https://www.jetbrains.com/lp/mono/ | `src/renderer/fonts/OFL-jetbrainsmono.txt` |

`scripts/fetch-fonts.mjs` is a dev utility that downloads font subsets from Google Fonts for vendoring; generated font files are committed so normal builds do not need network.

## 5) Icons / graphics / assets

| Asset | Path | Status | Notes |
|---|---|---|---|
| App icon PNG | `src/renderer/icon.png` | Tracked | Added in initial dev commit `743f8cb`. Provenance/rights should be verified before wide/public redistribution. |
| Build icon PNGs | `build/icon.png`, `build/icon-32/48/64/128/256.png` | Tracked | Packaging icons; verify same provenance/rights. |
| Build icon SVG | `build/icon.svg` | Tracked | Simple play/sync-style mark; verify provenance/rights before public redistribution. |
| Design screenshots | `design/screenshots/*.png` | Untracked dev artifact | Internal reference; not required for runtime. |
| 3D stage | `src/renderer/three-stage.mjs` | Tracked, original code | Procedurally generated in code using Three.js; no bundled 3D model/texture assets. |

**Action:** if icon provenance is uncertain, replace with an original or clearly licensed icon set before public release.

## 6) Syncplay protocol / server / name

- The app implements a **Syncplay-compatible** client over the Syncplay TCP/JSON-line protocol and connects to user-configured Syncplay servers.
- Default server in settings: `syncplay.pl:8999`, TLS on by default.
- **Syncplay** is an open-source project: https://syncplay.pl/ and https://github.com/Syncplay/syncplay. Official Syncplay is licensed under **Apache-2.0** upstream.
- This repo is an independent implementation; it does **not** bundle Syncplay server/client source code.
- `syncplay.pl` is an external public server/service; availability, terms, privacy, and policies are controlled by its operators, not this repo.
- Do not present this app as the official Syncplay desktop client.

## 7) Ad blocking / filter lists / optional extensions

- Built-in ad/tracker blocking uses `@ghostery/adblocker-electron` (`fromPrebuiltFull`), cached at Electron `userData/adblock-engine-full.bin`. See `ADBLOCKING.md`.
- Ghostery/adblocker packages are MPL-2.0. If you modify MPL-covered source files and distribute them, comply with MPL-2.0 requirements for those modified files.
- Prebuilt filter lists used by Ghostery may include/derive from third-party filter lists (e.g. EasyList/EasyPrivacy/uBlock filters depending on Ghostery prebuilt content). Those lists have their own licenses/attribution requirements. Review Ghostery upstream notices and prebuilt list provenance before wide redistribution.
- Cosmetic fallback selectors in `src/preload/page-preload.js` are a small conservative in-project list.
- Optional local unpacked extensions (`SYNCPLAY_EXTENSION_PATH`, `extensions/uBlock0.chromium`, `extensions/ubol`) are not bundled; `extensions/` is gitignored.
  - **uBlock Origin** is **GPL-3.0**. Do not bundle/redistribute it in installers/AppImage unless you fully comply with GPL obligations.
  - **uBO Lite** and other extensions have their own licenses; verify before redistribution.

## 8) Theme / visual inspiration

- The Three.js stage (`src/renderer/three-stage.mjs`) was written for this project. It was inspired by public visual references including Momiji Creek / Saltmere-style Three.js landing pages on threeui.com during development; no upstream source code, models, textures, or proprietary assets were intentionally copied into the repo. Reconfirm provenance before commercial/public release if needed.
- UI/theme code (purple/green stage themes, settings/chat overlay) is project code in this repo.

## 9) External services / runtime network behavior

- The app loads user-requested web pages in an embedded Electron webview. Those sites may have their own terms, copyright, DRM, ads, and tracking.
- The app connects to user-configured Syncplay servers (default `syncplay.pl`).
- Ghostery prebuilt engine download/caching behavior depends on library behavior and cache state; the app stores the engine locally in `userData`.
- No project-added telemetry or auto-update is intended. Verify dependency behavior before release.

## 10) Release checklist (licensing/attribution)

- [ ] Add a root `LICENSE` file with correct copyright holder.
- [ ] Verify icon/branding asset provenance; replace if uncertain.
- [ ] Keep font OFL license files with bundled fonts.
- [ ] Include Electron/Chromium/Node third-party notices in packaged builds.
- [ ] Generate a full production dependency license/SBOM report for the exact release build.
- [ ] Review Ghostery/adblocker and prebuilt filter list notices/provenance.
- [ ] Do not bundle `extensions/` (uBlock Origin GPL) unless license-compliant.
- [ ] Avoid presenting as official Syncplay; review Syncplay name/logo/trademark usage.
- [ ] Review third-party service terms (Syncplay servers, websites loaded by users).
