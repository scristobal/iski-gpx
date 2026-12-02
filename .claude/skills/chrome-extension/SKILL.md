---
name: chrome-extension
description: How the Chrome extension in extension/ works and what constrains it, plus building it, testing it in headless Chromium, and releasing it through GitHub. Use when changing extension code, adding a dependency the extension bundles, debugging "it does nothing" reports, or cutting a release.
---

# Chrome extension

## How it works

- MV3, **no permissions**: one content script (`dist/content.js`, an IIFE bundle
  of `extension/content.ts`) on `https://iski.cc/*` and
  `https://www.iski.app/*`. It adds a floating "⬇ My iSKI data" button and a
  panel inside a shadow DOM.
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

The load test starts headless Chromium with only this extension, opens both
sites logged out and checks: the button is injected, the panel opens, the login
check says "Not logged in", the share option shows only on iski.cc, and no
exception was thrown from the extension. Exits 1 otherwise.

- Branded Google Chrome ignores `--load-extension` (since v137); use Chromium or
  Chrome for Testing.
- Pages take a few seconds to load; flaky "not injected" without an exception is
  usually timing — rerun before debugging.
- Not automatable: logging in and the folder picker. A real end-to-end export
  needs a human: load unpacked, log in, click, pick a folder.

## Release

`.github/workflows/extension.yml` runs on every push / PR: tests, build, bundle
check, then uploads `iski-export-extension-<version>.zip` (manifest, dist,
icons) as an artifact. Pushing a tag `vX.Y.Z` (a valid Chrome version: 1–4 dot
separated integers) also sets that version in the manifest and publishes a
GitHub release with the zip:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

Users install by unzipping and using **Load unpacked** in `chrome://extensions`
(Developer mode); Chrome doesn't install extensions from outside its Web Store
any other way. Icons are rendered from `extension/icons/icon.svg`:

```sh
for s in 16 32 48 128; do rsvg-convert -w $s -h $s extension/icons/icon.svg -o extension/icons/icon$s.png; done
```
