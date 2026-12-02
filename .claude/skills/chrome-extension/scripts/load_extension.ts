/**
 * Headless load test for the extension: starts Chromium with only this
 * extension, opens both iSKI sites (logged out) and checks injection, the
 * panel and the login check, and collects exceptions thrown by the extension.
 *
 *   deno task extension
 *   deno run --allow-run=chromium --allow-net=127.0.0.1 --allow-read --allow-write \
 *     .claude/skills/chrome-extension/scripts/load_extension.ts [extension-dir] [chromium-binary]
 *
 * Exits 1 if a site isn't injected, the panel misbehaves, or the extension throws.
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
  result?: { result?: { value?: unknown } };
  params?: {
    exceptionDetails?: { text: string; exception?: { description?: string } };
  };
}

/** One DevTools session on a fresh tab, collecting exceptions while it lives. */
async function openTab(port: number) {
  const target = await (await fetch(
    `http://127.0.0.1:${port}/json/new?about:blank`,
    { method: "PUT" },
  )).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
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
  const evaluate = async (expression: string) =>
    (await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })).result?.result?.value;
  await send("Runtime.enable");
  return { send, evaluate, exceptions, close: () => ws.close() };
}

let failed = false;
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

  for (const { url, site, shareOption } of SITES) {
    const tab = await openTab(port);
    await tab.send("Page.navigate", { url });
    await delay(12_000);
    const injected = await tab.evaluate(
      `!!document.getElementById("iski-export-host")`,
    );
    let panel: Record<string, unknown> | null = null;
    if (injected) {
      await tab.evaluate(
        `document.getElementById("iski-export-host").shadowRoot.querySelector(".fab").click()`,
      );
      await delay(3000);
      panel = await tab.evaluate(`(() => {
        const r = document.getElementById("iski-export-host").shadowRoot;
        return {
          title: r.querySelector("h2")?.textContent,
          status: [...r.querySelectorAll(".muted")].map((e) => e.textContent).join(" | "),
          startDisabled: r.querySelector("button.primary")?.disabled,
          shareOption: !!r.querySelector("input[type=checkbox]"),
        };
      })()`) as Record<string, unknown>;
    }
    const fromExtension = tab.exceptions.filter((e) =>
      e.includes("chrome-extension://")
    );
    const ok = injected === true && panel !== null &&
      panel.title === `Download my ${site} data` &&
      String(panel.status).includes(`Not logged in to ${site}`) &&
      panel.startDisabled === true && panel.shareOption === shareOption &&
      fromExtension.length === 0;
    if (!ok) failed = true;
    console.log(
      `${ok ? "OK  " : "FAIL"} ${site}: injected=${injected} panel=${
        JSON.stringify(panel)
      }`,
    );
    for (const e of fromExtension) {
      console.log(`     exception: ${e.split("\n").slice(0, 3).join(" | ")}`);
    }
    tab.close();
  }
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
