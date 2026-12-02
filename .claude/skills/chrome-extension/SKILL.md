---
name: chrome-extension
description: How the Chrome extension in extension/ works and what constrains it, plus building it, testing it in headless Chromium, and releasing it through GitHub. Use when changing extension code, adding a dependency the extension bundles, debugging "it does nothing" reports, or cutting a release.
---

# Chrome extension

## How it works

- MV3, **no permissions**. Three bundles in `dist/` (IIFE, from
  `extension/*.ts`):
  - `content.js` on `https://iski.cc/*` and `https://www.iski.app/*`: a floating
    "Export my iSKI data" button (inline icon, pulses for a few seconds after
    load) and the export panel, inside a shadow DOM.
  - `background.js` (service worker): clicking the toolbar icon sends the tab
    `MSG.toggle`; if no content script answers (not an iSKI page, or opened
    before the extension was installed) it sets `popup.html` for that tab and
    opens it (falls back to opening iski.app). The content script says
    `MSG.hello` on load; the worker clears the popup override, sets the "⬇"
    badge and replies whether to open the panel right away.
  - `popup.js` (`popup.html`): buttons to open iski.app / iski.cc in a new tab
    via `MSG.openSite`; the panel opens there on load.
  - Message names and site URLs live in `messages.ts`. The worker exposes
    `globalThis.iskiExportOnActionClicked` only for the load test.
- The export runs **in the site's tab**, with the user's existing login:
  - iski.cc: token pair from `sessionStorage`, OAuth consumer extracted from the
    site's `App.<hash>.js`, requests signed with `Delphi`.
  - iski.app: plain same-origin `fetch` (the browser sends the session cookie).
- Output goes into a folder picked with the File System Access API (`FsStore`),
  same layout as the CLI. Existing files are skipped, so a stopped export
  resumes. Share-link creation is an opt-in checkbox.

## Constraints

- Content-script requests follow the **page's CORS**; they can't set `Cookie` or
  `Origin`. Anything iSKI's own page can't fetch, the extension can't either.
- `showDirectoryPicker` needs a user gesture: call it first in the click
  handler, before any other `await`.
- File System Access exists only in desktop Chromium browsers (Chrome, Edge…).
- **Everything bundled must be browser-safe.** A dependency that needs Node.js
  (e.g. `require("node:url")`) bundles fine but crashes the content script at
  load ("does nothing" on the page). Unit tests don't catch it; CI greps the
  bundle for `Dynamic require of` and the load test below shows the exception.
  This is why `gpx.ts` is hand-written instead of using gpx-builder 6.

## Build and test

```sh
deno task extension          # deno bundle --platform browser --format iife --minify
deno run --allow-run=chromium --allow-net=127.0.0.1 --allow-read --allow-write \
  .claude/skills/chrome-extension/scripts/load_extension.ts [extension-dir] [chromium-binary]
```

The load test starts headless Chromium with only this extension and, through the
background worker's DevTools session, checks on both sites (logged out): the
button and its label, the toolbar badge, that a toolbar click opens the panel
(login check says "Not logged in", share option only on iski.cc) and the page
button closes it, and that the extension threw nothing. On a blank tab it checks
that a toolbar click sets the popup, follows it to iski.app and expects the
panel to open there. Exits 1 if anything fails.

README screenshots (`docs/screenshots/`) are generated, never hand-made —
regenerate them whenever the extension's UI changes:

```sh
deno run --allow-run=chromium --allow-net=127.0.0.1 --allow-read --allow-write \
  .claude/skills/chrome-extension/scripts/screenshots.ts
```

It uses a fresh logged-out profile (no personal data), a dummy token for the
"ready" panel, and blurs the iSKI page so the shots show the extension, not
iSKI's branding. Large shots are WebP to keep the repo small.

- Branded Google Chrome ignores `--load-extension` (since v137); use Chromium or
  Chrome for Testing.
- Pages take a few seconds to load; flaky "not injected" without an exception is
  usually timing — rerun before debugging.
- Not automatable: logging in and the folder picker. A real end-to-end export
  needs a human: load unpacked, log in, click, pick a folder.

## Release

`.github/workflows/extension.yml` runs on every push / PR: tests, build, bundle
check, then uploads `iski-export-extension-<version>.zip` (manifest, popup.html,
dist, icons — add new top-level extension files to the zip step) as an artifact.
Pushing a tag `vX.Y.Z` (a valid Chrome version: 1–4 dot separated integers) also
sets that version in the manifest and publishes a GitHub release with the zip:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

Users install by unzipping and using **Load unpacked** in `chrome://extensions`
(Developer mode); Chrome doesn't install extensions from outside its Web Store
any other way. Icons are rendered from `extension/icons/icon.svg`:

```sh
for s in 16 32 48 128; do rsvg-convert -w $s -h $s extension/icons/icon.svg -o extension/icons/icon$s.png; done
```
