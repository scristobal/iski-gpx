import { ISKI_APP } from "./chrome_login.ts";
import type { AppApi } from "./iski_app.ts";

/**
 * CLI client for www.iski.app: keeps the HttpOnly session cookie itself (the
 * extension doesn't need this, the browser sends the cookie for it).
 */

/** Applies Set-Cookie headers to a cookie jar (name -> value). */
export function applySetCookies(
  jar: Map<string, string>,
  setCookies: string[],
): void {
  for (const header of setCookies) {
    const [pair, ...attrs] = header.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = attrs.some((a) => {
      const [k, v = ""] = a.split("=").map((s) => s.trim());
      return (/^max-age$/i.test(k) && Number(v) <= 0) ||
        (/^expires$/i.test(k) && Date.parse(v) < Date.now());
    });
    if (expired || value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

export function parseCookieHeader(header: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return jar;
}

/**
 * Session-cookie client for www.iski.app. When there is no session or the API
 * answers 401/403 and whoami confirms the session is gone, `login` provides a
 * fresh cookie (once per run).
 */
export class IskiApp implements AppApi {
  #jar: Map<string, string>;
  #freshThisRun = false;

  constructor(
    cookie: string | undefined,
    private readonly login: (reason: string) => Promise<string>,
  ) {
    this.#jar = parseCookieHeader(cookie ?? "");
  }

  get cookie(): string {
    return [...this.#jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async #send(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${ISKI_APP}${path}`, {
      method,
      redirect: "manual",
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(this.#jar.size ? { Cookie: this.cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    applySetCookies(this.#jar, res.headers.getSetCookie());
    return res;
  }

  async loggedIn(): Promise<boolean> {
    if (!this.#jar.size) return false;
    const res = await this.#send("GET", "/api/user/whoami");
    const j = await res.json().catch(() => null);
    return !!j?.user;
  }

  async ensureLoggedIn(): Promise<void> {
    if (!(await this.loggedIn())) {
      await this.#renew(
        this.#jar.size
          ? "The stored iski.app session has expired."
          : "No stored iski.app session.",
      );
    }
  }

  /** Response body exactly as received; throws on HTTP errors. */
  async text(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<string> {
    while (true) {
      const res = await this.#send(method, path, body);
      if (
        (res.status === 401 || res.status === 403) && !this.#freshThisRun &&
        !(await this.loggedIn())
      ) {
        await res.body?.cancel();
        await this.#renew("The iski.app session has expired.");
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`${method} ${path} -> HTTP ${res.status}`);
      }
      return res.text();
    }
  }

  async #renew(reason: string): Promise<void> {
    this.#jar = parseCookieHeader(await this.login(reason));
    this.#freshThisRun = true;
  }
}
