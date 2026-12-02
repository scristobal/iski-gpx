/**
 * Interactive logins through a throwaway Chrome profile.
 *
 * Chrome is started with a fresh, temporary user-data-dir and remote debugging
 * on a random local port. While the user logs in, a site-specific check polls
 * the open pages through the DevTools protocol; once it returns credentials,
 * Chrome is closed and the profile deleted.
 */

export interface UserToken {
  token: string;
  tokenSecret: string;
}

export interface LoginOptions {
  /** Directory in which the temporary Chrome profile is created. */
  profileParent: string;
  timeoutMs?: number;
  /** Only for automated checks: no visible window. */
  headless?: boolean;
}

/** What a login check can do with one open page. */
export interface LoginPage {
  url: string;
  /** Evaluates a JS expression in the page (promises are awaited). */
  evaluate(expression: string): Promise<unknown>;
  /** All cookies (HttpOnly included) the browser would send to these URLs. */
  cookies(urls: string[]): Promise<{ name: string; value: string }[]>;
}

export const CHROME_CANDIDATES = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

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

/** Sends one DevTools protocol command to a target and returns its result. */
function cdp(
  wsUrl: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("DevTools call timed out"));
    }, 10_000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result ?? {});
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("DevTools connection failed"));
    };
  });
}

function loginPage(target: Target): LoginPage {
  const ws = target.webSocketDebuggerUrl!;
  return {
    url: target.url,
    async evaluate(expression) {
      const r = await cdp(ws, "Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      return (r.result as { value?: unknown } | undefined)?.value;
    },
    async cookies(urls) {
      const r = await cdp(ws, "Network.getCookies", { urls });
      return (r.cookies as { name: string; value: string }[]) ?? [];
    },
  };
}

/**
 * Opens Chrome on `startUrl` and polls every page whose URL starts with
 * `pageUrlPrefix` with `check` until it returns a value (the credentials).
 */
export async function loginWithChrome<T>(
  startUrl: string,
  pageUrlPrefix: string,
  check: (page: LoginPage) => Promise<T | undefined>,
  {
    profileParent,
    timeoutMs = 10 * 60 * 1000,
    headless = false,
  }: LoginOptions,
): Promise<T> {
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
        throw new Error("Timed out waiting for the login.");
      }

      const pages = (await listTargets(port).catch(() => [])).filter((t) =>
        t.type === "page" && t.url.startsWith(pageUrlPrefix) &&
        t.webSocketDebuggerUrl
      );
      for (const page of pages) {
        const value = await check(loginPage(page)).catch(() => undefined);
        if (value !== undefined) return value;
      }
      await delay(1000);
    }
  } finally {
    Deno.removeSignalListener("SIGINT", onInterrupt);
    await cleanup();
  }
}

// ------------------------------------------------------- site-specific logins

const TOKEN_EXPRESSION = `(() => {
  try {
    const token = sessionStorage.getItem("oauth_token");
    const tokenSecret = sessionStorage.getItem("oauth_token_secret");
    return token && tokenSecret ? { token, tokenSecret } : null;
  } catch { return null; }
})()`;

function isUserToken(v: unknown): v is UserToken {
  return typeof v === "object" && v !== null &&
    typeof (v as UserToken).token === "string" &&
    typeof (v as UserToken).tokenSecret === "string";
}

/** iski.cc keeps its OAuth access token pair in sessionStorage. */
export function loginIskiCc(opts: LoginOptions): Promise<UserToken> {
  return loginWithChrome(
    "https://iski.cc/en/community/tracks",
    "https://iski.cc/",
    async (page) => {
      const v = await page.evaluate(TOKEN_EXPRESSION);
      return isUserToken(v) ? v : undefined;
    },
    opts,
  );
}

export const ISKI_APP = "https://www.iski.app";

const WHOAMI_EXPRESSION =
  `fetch("/api/user/whoami", { headers: { Accept: "application/json" } })
  .then((r) => r.json()).then((j) => !!(j && j.user)).catch(() => false)`;

/** Turns cookies into a Cookie request header value. */
export function cookieHeader(
  cookies: { name: string; value: string }[],
): string {
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

/**
 * iski.app uses an HttpOnly session cookie: once the page reports a logged-in
 * user, all cookies for the site are returned as a Cookie header value.
 */
export function loginIskiApp(opts: LoginOptions): Promise<string> {
  return loginWithChrome(
    `${ISKI_APP}/login`,
    `${ISKI_APP}/`,
    async (page) => {
      if ((await page.evaluate(WHOAMI_EXPRESSION)) !== true) return undefined;
      const cookies = await page.cookies([`${ISKI_APP}/`]);
      return cookies.length ? cookieHeader(cookies) : undefined;
    },
    opts,
  );
}
