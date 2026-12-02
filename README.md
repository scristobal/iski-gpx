# iski-gpx

**Take your ski days with you.** Every track you ever recorded with iSKI, as GPX
files you can open in Strava, Google Earth or any map app, plus iSKI's raw data
and your photos, saved to your own computer.

![The export panel on iski.cc](docs/screenshots/overview.webp)

## What you get

- **A GPX file for every ski day**, with the best detail iSKI has (down to a
  point every 2–3 seconds) and correct times: iSKI stored older tracks an hour
  or two off, the export fixes that.
- **Everything else iSKI keeps about your days:** the raw data from both iSKI
  sites (iski.cc and iski.app), your photos in full resolution, and the lifts
  and runs of each day.
- **Your data stays yours:** the extension runs in your logged-in iSKI tab, asks
  for no permissions, talks only to iSKI and writes straight into a folder you
  choose. Run it again any time; it only fetches what's new.

```
your-folder/
├── iski.cc/
│   ├── gpx/          one .gpx per track
│   └── raw/          iSKI's own data, untouched
└── iski.app/
    ├── gpx/
    ├── pictures/     your photos
    └── raw/          stats, lifts and runs per day
```

## Get it

1. Download the zip from the
   [latest release](https://github.com/scristobal/iski-gpx/releases/latest) and
   unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and pick the unzipped folder. Pin its icon from the puzzle-piece
   menu.
3. Log in on [iski.app](https://www.iski.app/activity/list) or
   [iski.cc](https://iski.cc/en/community/tracks), click the extension's icon
   (or the **Export my iSKI data** button on the page), then **Choose folder &
   download**.

<img src="docs/screenshots/popup.png" width="300" alt="The toolbar menu offering to open iski.app or iski.cc">

Clicking the icon anywhere else offers to open either site. Works in desktop
Chrome and Edge. Not affiliated with iSKI or intermaps.

Prefer a terminal? `cp .env.example .env`, add the iski.cc consumer key and
secret, then `deno task export`.

Working on the code? Start with [AGENTS.md](AGENTS.md).
