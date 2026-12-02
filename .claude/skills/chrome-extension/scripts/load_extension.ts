/**
 * Headless load test for the extension: starts Chromium with only this
 * extension, opens both iSKI sites (logged out) and checks the page button,
 * the panel, the login check, the toolbar icon (badge, toggle via the
 * background worker) and the popup flow on a non-iSKI tab. Collects exceptions
 * thrown by the extension.
 *
 *   deno task extension
 *   deno run --allow-run=chromium --allow-net=127.0.0.1 --allow-read --allow-write \
 *     .claude/skills/chrome-extension/scripts/load_extension.ts [extension-dir] [chromium-binary]
 *
 * Exits 1 if any check fails.
 */

const extensionDir = await Deno.realPath(Deno.args[0] ?? "extension");
const chromium = Deno.args[1] ?? "chromium";
const SITES = [
  {
    url: "https://iski.cc/en/community/tracks",
    site: "iski.cc",
    shareOption: true,
  },
  { url: "https://www.iski.app/login", site: "iski.app", shareOption: false },
];

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const profile = await Deno.makeTempDir({ prefix: "iski-ext-test-" });
const chrome = new Deno.Command(chromium, {
  args: [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--headless=new",
    "--no-first-run",
    `--disable-extensions-except=${extensionDir}`,
    `--load-extension=${extensionDir}`,
    "about:blank",
  ],
  stdout: "null",
  stderr: "null",
}).spawn();

interface CdpMessage {
  id?: number;
  method?: string;
  result?: {
    result?: { value?: unknown };
    exceptionDetails?: { text: string };
  };
  params?: {
    exceptionDetails?: { text: string; exception?: { description?: string } };
  };
}

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/** A DevTools session on one target, collecting exceptions while it lives. */
async function session(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => (ws.onopen = r));
  let nextId = 0;
  const pending = new Map<number, (m: CdpMessage) => void>();
  const exceptions: string[] = [];
  ws.onmessage = (e) => {
    const m: CdpMessage = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)!(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params!.exceptionDetails!;
      exceptions.push(d.exception?.description ?? d.text);
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<CdpMessage>((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression: string) => {
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error(`evaluate failed: ${r.result.exceptionDetails.text}`);
    }
    return r.result?.result?.value;
  };
  await send("Runtime.enable");
  return { send, evaluate, exceptions, close: () => ws.close() };
}

const PANEL_STATE = `(() => {
  const r = document.getElementById("iski-export-host")?.shadowRoot;
  if (!r) return null;
  return {
    open: !r.querySelector(".panel").hidden,
    fab: r.querySelector(".fab")?.textContent.trim(),
    title: r.querySelector("h2")?.textContent,
    status: [...r.querySelectorAll(".muted")].map((e) => e.textContent).join(" | "),
    startDisabled: r.querySelector("button.primary")?.disabled,
    shareOption: !!r.querySelector("input[type=checkbox]"),
  };
})()`;

let failed = false;
const check = (ok: boolean, what: string) => {
  if (!ok) failed = true;
  console.log(`${ok ? "OK  " : "FAIL"} ${what}`);
};

try {
  let port = 0;
  for (let i = 0; i < 150 && !port; i++) {
    try {
      port = parseInt(
        (await Deno.readTextFile(`${profile}/DevToolsActivePort`)).split(
          "\n",
        )[0],
      );
    } catch {
      await delay(100);
    }
  }
  if (!port) throw new Error(`${chromium} did not start`);
  await delay(3000); // let the extension finish loading
  const targets = async (): Promise<Target[]> =>
    await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

  const swTarget = (await targets()).find((t) =>
    t.type === "service_worker" && t.url.endsWith("/dist/background.js")
  );
  if (!swTarget) throw new Error("background worker not found");
  const sw = await session(swTarget.webSocketDebuggerUrl);
  const newestTab = () =>
    sw.evaluate(
      `chrome.tabs.query({}).then((ts) => ts.reduce((a, b) => (b.id > a.id ? b : a)))
        .then((t) => ({ id: t.id, windowId: t.windowId }))`,
    ) as Promise<{ id: number; windowId: number }>;

  for (const { url, site, shareOption } of SITES) {
    const target = await (await fetch(
      `http://127.0.0.1:${port}/json/new?about:blank`,
      { method: "PUT" },
    )).json();
    const page = await session(target.webSocketDebuggerUrl);
    await page.send("Page.navigate", { url });
    await delay(12_000);
    const tab = await newestTab();

    const initial = await page.evaluate(PANEL_STATE) as
      | Record<string, unknown>
      | null;
    check(initial !== null, `${site}: button injected`);
    if (!initial) continue;
    check(
      initial.fab === "Export my iSKI data",
      `${site}: button label "${initial.fab}"`,
    );

    const badge = await sw.evaluate(
      `chrome.action.getBadgeText({ tabId: ${tab.id} })`,
    );
    const popup = await sw.evaluate(
      `chrome.action.getPopup({ tabId: ${tab.id} })`,
    );
    check(
      badge === "⬇" && popup === "",
      `${site}: toolbar badge "${badge}", no popup override`,
    );

    await sw.evaluate(`iskiExportOnActionClicked(${JSON.stringify(tab)})`);
    await delay(2500);
    const afterIcon = await page.evaluate(PANEL_STATE) as Record<
      string,
      unknown
    >;
    check(
      afterIcon.open === true &&
        afterIcon.title === `Download my ${site} data` &&
        String(afterIcon.status).includes(`Not logged in to ${site}`) &&
        afterIcon.startDisabled === true &&
        afterIcon.shareOption === shareOption,
      `${site}: toolbar click opens the panel (${
        JSON.stringify(afterIcon.status).slice(0, 80)
      }…)`,
    );

    await page.evaluate(
      `document.getElementById("iski-export-host").shadowRoot.querySelector(".fab").click()`,
    );
    const afterFab = await page.evaluate(PANEL_STATE) as Record<
      string,
      unknown
    >;
    check(afterFab.open === false, `${site}: page button closes it again`);

    const thrown = page.exceptions.filter((e) =>
      e.includes("chrome-extension://")
    );
    check(thrown.length === 0, `${site}: no exceptions from the extension`);
    for (const e of thrown) {
      console.log(`     ${e.split("\n").slice(0, 3).join(" | ")}`);
    }
    page.close();
  }

  // Toolbar click on a page without the content script: popup, then iski.app opens with the panel.
  const blank =
    await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
      method: "PUT",
    })).json();
  await delay(1000);
  const blankTab = await newestTab();
  await sw.evaluate(`iskiExportOnActionClicked(${JSON.stringify(blankTab)})`);
  const popupUrl = String(
    await sw.evaluate(`chrome.action.getPopup({ tabId: ${blankTab.id} })`),
  );
  check(
    popupUrl.endsWith("/popup.html"),
    "other page: toolbar click sets the popup",
  );
  await delay(1500);
  const popupTarget = (await targets()).find((t) =>
    t.url.endsWith("/popup.html")
  );
  if (popupTarget) {
    const p = await session(popupTarget.webSocketDebuggerUrl);
    await p.evaluate(
      `document.querySelector('button[data-site="iski.app"]').click()`,
    ).catch(() => {});
    p.close();
  } else {
    console.log(
      "     (popup can't open headless; the fallback opens iski.app instead)",
    );
  }
  await delay(12_000);
  const opened = (await targets()).find((t) =>
    t.type === "page" && t.url.startsWith("https://www.iski.app/")
  );
  let openedState: Record<string, unknown> | null = null;
  if (opened) {
    const p = await session(opened.webSocketDebuggerUrl);
    openedState = await p.evaluate(PANEL_STATE) as
      | Record<string, unknown>
      | null;
    p.close();
  }
  check(
    openedState?.open === true,
    "other page: iski.app opens with the panel open",
  );
  void blank;
  sw.close();
} finally {
  try {
    chrome.kill("SIGTERM");
  } catch { /* already exited */ }
  await chrome.status;
  for (let i = 0; i < 20; i++) {
    try {
      await Deno.remove(profile, { recursive: true });
      break;
    } catch {
      await delay(250);
    }
  }
}
if (failed) Deno.exit(1);
