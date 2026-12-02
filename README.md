# iski-gpx

Download your own iSKI ski tracks (raw data, GPX files, photos) from
[iski.cc](https://iski.cc/en/community/tracks) and
[iski.app](https://www.iski.app/activity/list).

**Chrome extension:** get the zip from the
[latest release](https://github.com/scristobal/iski-gpx/releases/latest), unzip
it, open `chrome://extensions`, turn on Developer mode and **Load unpacked** the
folder. Then log in on either site and click **⬇ My iSKI data**.

**Command line:** `cp .env.example .env`, add the iski.cc consumer key and
secret, then `deno task export`.

Working on the code? Start with [AGENTS.md](AGENTS.md).
