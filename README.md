# iski-gpx

Download your own iSKI ski tracks (raw data, GPX files, photos) from
[iski.cc](https://iski.cc/en/community/tracks) and
[iski.app](https://www.iski.app/activity/list).

**Chrome extension:** get the zip from the
[latest release](https://github.com/scristobal/iski-gpx/releases/latest), unzip
it, open `chrome://extensions`, turn on Developer mode and **Load unpacked** the
folder (pin it from the puzzle-piece menu so its icon stays visible). Then log
in on either site and click the extension's icon, or the **Export my iSKI data**
button in the bottom-right corner of the page.

**Command line:** `cp .env.example .env`, add the iski.cc consumer key and
secret, then `deno task export`.

Working on the code? Start with [AGENTS.md](AGENTS.md).
