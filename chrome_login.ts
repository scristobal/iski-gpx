/**
 * Interactive iSKI login through a throwaway Chrome profile.
 *
 * Chrome is started with a fresh, temporary user-data-dir and remote debugging
 * on a random local port. Once the user has logged in on iski.cc, the web app
 * keeps its OAuth access token pair in sessionStorage; we read it through the
 * DevTools protocol, close Chrome and delete the profile. The tokens are only
 * returned to the caller, never written to disk.
 */

export interface UserToken {
  token: string;
  tokenSecret: string;
}

export interface LoginOptions {
  /** Directory in which the temporary Chrome profile is created. */
  profileParent: string;
  startUrl?: string;
  timeoutMs?: number;
  /** Only for automated checks: no visible window. */
  headless?: boolean;
}

export const CHROME_CANDIDATES = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

const TOKEN_EXPRESSION = `(() => {
  try {
    const token = sessionStorage.getItem("oauth_token");
    const tokenSecret = sessionStorage.getItem("oauth_token_secret");
    return token && tokenSecret ? { token, tokenSecret } : null;
  } catch { return null; }
})()`;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function spawnChrome(args: string[]): Deno.ChildProcess {
  for (const bin of CHROME_CANDIDATES) {
    try {
      return new Deno.Command(bin, {
        args,
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).spawn();
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  throw new Error(`Chrome not found (tried ${CHROME_CANDIDATES.join(", ")}).`);
}

/** Chrome writes the chosen debugging port to <profile>/DevToolsActivePort. */
async function readDevToolsPort(
  profile: string,
  isRunning: () => boolean,
): Promise<number> {
  for (let i = 0; i < 150 && isRunning(); i++) {
    try {
      const port = parseInt(
        (await Deno.readTextFile(`${profile}/DevToolsActivePort`)).split(
          "\n",
        )[0],
      );
      if (port > 0) return port;
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
    await delay(100);
  }
  throw new Error("Chrome did not start its DevTools endpoint.");
}

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

async function listTargets(port: number): Promise<Target[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return await res.json();
}

/** Runs one Runtime.evaluate on a page target and returns its JSON value. */
function evaluate(wsUrl: string, expression: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("DevTools call timed out"));
    }, 5000);
    ws.onopen = () =>
      ws.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true },
      }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result?.result?.value);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("DevTools connection failed"));
    };
  });
}

function isUserToken(v: unknown): v is UserToken {
  return typeof v === "object" && v !== null &&
    typeof (v as UserToken).token === "string" &&
    typeof (v as UserToken).tokenSecret === "string";
}

export async function loginWithChrome(
  {
    profileParent,
    startUrl = "https://iski.cc/en/community/tracks",
    timeoutMs = 10 * 60 * 1000,
    headless = false,
  }: LoginOptions,
): Promise<UserToken> {
  const profile = await Deno.makeTempDir({
    dir: profileParent,
    prefix: ".chrome-profile-",
  });

  const chrome = spawnChrome([
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    ...(headless ? ["--headless=new"] : ["--new-window"]),
    startUrl,
  ]);
  let running = true;
  const exited = chrome.status.then(() => {
    running = false;
  });

  const cleanup = async () => {
    if (running) {
      try {
        chrome.kill("SIGTERM");
      } catch { /* already gone */ }
    }
    await exited;
    // Chrome's helper processes can still flush files into the profile for a
    // moment after the main process is gone, so retry until it is really empty.
    for (let attempt = 1;; attempt++) {
      try {
        await Deno.remove(profile, { recursive: true });
        return;
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) return;
        if (attempt === 20) {
          console.warn(
            `Could not delete temporary Chrome profile ${profile}: ${e}`,
          );
          return;
        }
        await delay(250);
      }
    }
  };
  const onInterrupt = () => cleanup().finally(() => Deno.exit(130));
  Deno.addSignalListener("SIGINT", onInterrupt);

  try {
    const port = await readDevToolsPort(profile, () => running);
    const deadline = Date.now() + timeoutMs;

    while (true) {
      if (!running) {
        throw new Error("Chrome was closed before the login finished.");
      }
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for the iSKI login.");
      }

      const pages = (await listTargets(port).catch(() => [])).filter((t) =>
        t.type === "page" && t.url.startsWith("https://iski.cc/") &&
        t.webSocketDebuggerUrl
      );
      for (const page of pages) {
        const value = await evaluate(
          page.webSocketDebuggerUrl!,
          TOKEN_EXPRESSION,
        )
          .catch(() => null);
        if (isUserToken(value)) return value;
      }
      await delay(1000);
    }
  } finally {
    Deno.removeSignalListener("SIGINT", onInterrupt);
    await cleanup();
  }
}
