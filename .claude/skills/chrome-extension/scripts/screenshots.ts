/**
 * Regenerates the README screenshots in docs/screenshots/ with headless
 * Chromium and the built extension. Logged out, fresh profile: no personal
 * data. The "ready" panel uses a dummy token in sessionStorage (the panel only
 * checks that one exists; nothing is sent anywhere).
 *
 *   deno task extension
 *   deno run --allow-run=chromium --allow-net=127.0.0.1 --allow-read --allow-write \
 *     .claude/skills/chrome-extension/scripts/screenshots.ts [extension-dir] [out-dir] [chromium-binary]
 */

const extensionDir = await Deno.realPath(Deno.args[0] ?? "extension");
const outDir = Deno.args[1] ?? "docs/screenshots";
const chromium = Deno.args[2] ?? "chromium";
await Deno.mkdir(outDir, { recursive: true });

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const profile = await Deno.makeTempDir({ prefix: "iski-ext-shots-" });
const chrome = new Deno.Command(chromium, {
  args: [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--headless=new",
    "--no-first-run",
    "--hide-scrollbars",
    `--disable-extensions-except=${extensionDir}`,
    `--load-extension=${extensionDir}`,
    "about:blank",
  ],
  stdout: "null",
  stderr: "null",
}).spawn();

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

async function session(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => (ws.onopen = r));
  let nextId = 0;
  const pending = new Map<
    number,
    (m: { result?: Record<string, unknown> }) => void
  >();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)!(m);
      pending.delete(m.id);
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++nextId;
      pending.set(id, (m) => resolve(m.result ?? {}));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = (expression: string) =>
    send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
  const viewport = (width: number, height: number) =>
    send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false,
    });
  /** Saves the viewport (or a clip, in CSS pixels) as PNG or WebP by file extension. */
  const shot = async (
    file: string,
    clip?: { x: number; y: number; width: number; height: number },
  ) => {
    const r = await send("Page.captureScreenshot", {
      // .webp for the big ones (much smaller in the repo), .png otherwise
      ...(file.endsWith(".webp")
        ? { format: "webp", quality: 90 }
        : { format: "png" }),
      ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
    });
    await Deno.writeFile(
      `${outDir}/${file}`,
      Uint8Array.from(atob(r.data as string), (c) => c.charCodeAt(0)),
    );
    console.log(`wrote ${outDir}/${file}`);
  };
  return { send, evaluate, viewport, shot, close: () => ws.close() };
}

const HOST = `document.getElementById("iski-export-host").shadowRoot`;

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
  await delay(3000);
  const targets = async (): Promise<Target[]> =>
    await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const newTab = async () =>
    session(
      (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
        method: "PUT",
      })).json()).webSocketDebuggerUrl,
    );

  // 1. The page with button + open panel, on the public
  //    iski.cc home page (no login form next to a "ready" panel).
  const page = await newTab();
  await page.viewport(1280, 800);
  await page.send("Page.navigate", { url: "https://iski.cc/en/" });
  await delay(12_000);
  // Close the site's cookie notice if it shows; it would cover the button.
  await page.evaluate(
    `document.querySelector(".cc-window .cc-dismiss, .cc-window .cc-deny")?.click()`,
  );
  // Blur and dim the site itself: the screenshots show the extension, not
  // iSKI's branding or photos. The extension's UI lives outside <body>.
  await page.evaluate(
    `document.body.style.filter = "blur(16px) brightness(0.6)"`,
  );
  await page.evaluate(
    `sessionStorage.setItem("oauth_token", "demo"); sessionStorage.setItem("oauth_token_secret", "demo")`,
  );
  await page.evaluate(`${HOST}.querySelector(".fab").click()`);
  await delay(1500);
  await page.shot("overview.webp");
  page.close();

  // 2. The toolbar popup outside the iSKI sites (opened by the extension
  //    itself; DevTools can't navigate a tab to an extension page). Match our
  //    worker by its URL: Chromium runs built-in extensions with workers too.
  const swTarget = (await targets()).find((t) =>
    t.type === "service_worker" && t.url.endsWith("/dist/background.js")
  );
  if (!swTarget) throw new Error("extension worker not found");
  const sw = await session(swTarget.webSocketDebuggerUrl);
  await sw.evaluate(
    `chrome.tabs.create({ url: chrome.runtime.getURL("popup.html") })`,
  );
  await delay(1500);
  const popupTarget = (await targets()).find((t) =>
    t.url.endsWith("/popup.html")
  );
  if (!popupTarget) throw new Error("popup page did not open");
  const popup = await session(popupTarget.webSocketDebuggerUrl);
  await popup.viewport(308, 236);
  await delay(500);
  await popup.shot("popup.png");
  popup.close();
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
