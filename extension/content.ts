/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

/**
 * Content script for iski.cc and www.iski.app: adds a "Download my data"
 * button. The export runs in this tab, with the session the user is already
 * logged in with, and writes into a folder the user picks (same layout as the
 * CLI: iski.cc/… and iski.app/…). Existing files are skipped, so an
 * interrupted export resumes.
 */

import { Delphi, type UserToken } from "../delphi.ts";
import { errorMessage, type Log } from "../io.ts";
import { type AppApi, runIskiApp } from "../iski_app.ts";
import { runIskiCc } from "../iski_cc.ts";
import { canPickFolders, FsStore, pickFolder } from "./fs_store.ts";

type Site = "iski.cc" | "iski.app";
const site: Site | undefined = location.hostname === "iski.cc"
  ? "iski.cc"
  : location.hostname === "www.iski.app"
  ? "iski.app"
  : undefined;

// ------------------------------------------------------------------ iski.cc

/** The iski.cc web app keeps the user's OAuth token pair in sessionStorage. */
function iskiCcToken(): UserToken | undefined {
  const token = sessionStorage.getItem("oauth_token");
  const tokenSecret = sessionStorage.getItem("oauth_token_secret");
  return token && tokenSecret ? { token, tokenSecret } : undefined;
}

/**
 * The OAuth consumer of the iski.cc web app ships in its own JavaScript
 * (App.<hash>.js); read it from there instead of bundling it.
 */
async function iskiCcConsumer() {
  const urls = new Set<string>();
  for (const s of document.scripts) if (s.src) urls.add(s.src);
  for (const e of performance.getEntriesByType("resource")) {
    if (e.name.endsWith(".js")) urls.add(e.name);
  }
  const ordered = [...urls].filter((u) => new URL(u).hostname === "iski.cc")
    .sort((a, b) => Number(/\/App\./.test(b)) - Number(/\/App\./.test(a)));
  for (const url of ordered) {
    const js = await (await fetch(url)).text();
    const m = js.match(/consumer:\{key:([\w$]+|"[^"]+"),secret:"([^"]+)"/);
    if (!m) continue;
    const key = m[1].startsWith('"')
      ? m[1].slice(1, -1)
      : js.match(new RegExp(`\\b${m[1].replace("$", "\\$")}="([^"]+)"`))?.[1];
    if (key) return { consumerKey: key, consumerSecret: m[2] };
  }
  throw new Error(
    "Could not find the iski.cc OAuth consumer in the site's scripts.",
  );
}

// ----------------------------------------------------------------- iski.app

const iskiApp: AppApi = {
  async text(method, path, body) {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? "iski.app says you're not logged in (anymore). Log in and try again."
          : `${method} ${path} -> HTTP ${res.status}`,
      );
    }
    return res.text();
  },
};

async function iskiAppLoggedIn(): Promise<boolean> {
  try {
    const j = JSON.parse(await iskiApp.text("GET", "/api/user/whoami"));
    return !!j?.user;
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------------- UI

const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
  .fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
    background: #0a5cc2; color: #fff; border: 0; border-radius: 20px;
    padding: 9px 14px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.3); }
  .panel { position: fixed; right: 16px; bottom: 64px; z-index: 2147483647;
    width: min(420px, calc(100vw - 32px)); max-height: 70vh; display: flex;
    flex-direction: column; gap: 8px; padding: 14px; background: #fff;
    color: #1a1a1a; border-radius: 10px; box-shadow: 0 4px 20px rgba(0,0,0,.35); }
  .panel[hidden] { display: none; }
  h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .muted { color: #555; }
  label { display: flex; gap: 6px; align-items: flex-start; }
  .row { display: flex; gap: 8px; }
  button.primary, button.stop { border: 0; border-radius: 6px; padding: 7px 12px; cursor: pointer; }
  button.primary { background: #0a5cc2; color: #fff; }
  button.stop { background: #e5e5e5; color: #1a1a1a; }
  button:disabled { opacity: .5; cursor: default; }
  progress { width: 100%; }
  .log { overflow: auto; min-height: 60px; max-height: 30vh; padding: 6px;
    background: #f4f4f4; border-radius: 6px; font-family: ui-monospace, monospace;
    font-size: 11px; white-space: pre-wrap; }
  .warn { color: #8a5a00; } .error { color: #b00020; }
`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function mount(site: Site) {
  const host = el("div", { id: "iski-export-host" });
  const root = host.attachShadow({ mode: "open" });
  root.append(el("style", { textContent: CSS }));

  const fab = el("button", { className: "fab", textContent: "⬇ My iSKI data" });
  const status = el("div", {
    className: "muted",
    textContent: "Checking login…",
  });
  const share = el("input", { type: "checkbox" });
  const start = el("button", {
    className: "primary",
    textContent: "Choose folder & download",
    disabled: true,
  });
  const stop = el("button", {
    className: "stop",
    textContent: "Stop",
    disabled: true,
  });
  const phase = el("div", { className: "muted" });
  const bar = el("progress", { max: 1, value: 0 });
  const logBox = el("div", { className: "log" });

  const panel = el(
    "div",
    { className: "panel", hidden: true },
    el("h2", { textContent: `Download my ${site} data` }),
    el("div", {
      className: "muted",
      textContent:
        `Saves raw ${site} data, GPX files${
          site === "iski.app" ? " and photos" : ""
        } into a folder you pick (subfolder ${site}/). ` +
        "Keep this tab open; running it again only fetches what's missing.",
    }),
    status,
    ...(site === "iski.cc"
      ? [el(
        "label",
        {},
        share,
        el("span", {
          textContent:
            "Create share links for tracks never shared (needed for ~3 s detail instead of ~500 points, but makes those tracks viewable by anyone with the link)",
        }),
      )]
      : []),
    el("div", { className: "row" }, start, stop),
    phase,
    bar,
    logBox,
  );
  root.append(fab, panel);
  document.documentElement.append(host);

  const append = (cls: string, msg: string) => {
    logBox.append(el("div", { className: cls, textContent: msg }));
    while (logBox.childElementCount > 400) logBox.firstElementChild!.remove();
    logBox.scrollTop = logBox.scrollHeight;
  };
  const log: Log = {
    info: (m) => append("", m),
    warn: (m) => append("warn", m),
    error: (m) => append("error", m),
    progress: (p, done, total) => {
      phase.textContent = `${p}: ${done} / ${total}`;
      bar.max = Math.max(total, 1);
      bar.value = done;
    },
  };

  let running: AbortController | undefined;

  async function checkReady() {
    if (running) return;
    if (!canPickFolders()) {
      status.textContent =
        "This browser can't save into folders (needs desktop Chrome, Edge or another Chromium browser).";
      return;
    }
    const loggedIn = site === "iski.cc"
      ? !!iskiCcToken()
      : await iskiAppLoggedIn();
    status.textContent = loggedIn
      ? `Logged in to ${site}. Ready.`
      : `Not logged in to ${site}. Log in on this page first, then reopen this panel.`;
    start.disabled = !loggedIn;
    host.dataset.ready = String(loggedIn);
  }

  fab.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) checkReady();
  });

  stop.addEventListener("click", () => running?.abort());

  start.addEventListener("click", async () => {
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await pickFolder(); // first, while the click still counts as a user gesture
    } catch (e) {
      if ((e as DOMException).name !== "AbortError") log.error(errorMessage(e));
      return;
    }
    running = new AbortController();
    start.disabled = true;
    stop.disabled = false;
    logBox.replaceChildren();
    const common = { store: new FsStore(dir), log, signal: running.signal };
    try {
      if (site === "iski.cc") {
        const token = iskiCcToken();
        if (!token) throw new Error("Not logged in to iski.cc.");
        const api = new Delphi(await iskiCcConsumer(), token, () => {
          // The site may have refreshed its session in the meantime.
          const fresh = iskiCcToken();
          if (fresh && fresh.token !== token.token) {
            return Promise.resolve(fresh);
          }
          return Promise.reject(
            new Error(
              "iski.cc rejected the login. Reload the page, log in again and retry.",
            ),
          );
        });
        await runIskiCc(common, { api, allowShare: share.checked });
      } else {
        await runIskiApp(common, iskiApp);
      }
      log.info(`Done. Everything is in the folder you picked, under ${site}/.`);
    } catch (e) {
      if (running.signal.aborted) {
        log.warn("Stopped. Run again to continue where it left off.");
      } else log.error(`Export failed: ${errorMessage(e)}`);
    } finally {
      running = undefined;
      stop.disabled = true;
      await checkReady();
    }
  });
}

if (site && !document.getElementById("iski-export-host")) mount(site);
