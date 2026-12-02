/** Messages between the content script, the background worker and the popup. */

export const MSG = {
  /** content → background on load; answered with `HelloReply`. */
  hello: "iski-export:hello",
  /** background → content: show/hide the export panel. */
  toggle: "iski-export:toggle",
  /** popup → background: open one of `SITES` in a new tab, panel open. */
  openSite: "iski-export:open-site",
} as const;

export type Message =
  | { type: typeof MSG.hello }
  | { type: typeof MSG.toggle }
  | { type: typeof MSG.openSite; site: keyof typeof SITES };

export interface HelloReply {
  openPanel: boolean;
}

/** Where to send someone who wants to export from each site. */
export const SITES = {
  "iski.cc": "https://iski.cc/en/community/tracks",
  "iski.app": "https://www.iski.app/activity/list",
} as const;
