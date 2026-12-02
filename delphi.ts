import { type OAuthCredentials, oauthHeader } from "./oauth.ts";
import type { UserToken } from "./chrome_login.ts";

/**
 * Client for delphi.iski.cc. Signs every request with OAuth 1.0a and, when
 * there is no token yet or the API rejects the current one (HTTP 401, e.g.
 * expired), asks `login` for a fresh token and retries once.
 */
export class Delphi {
  #token?: UserToken;
  #freshThisRun = false;

  constructor(
    private readonly consumer: Pick<
      OAuthCredentials,
      "consumerKey" | "consumerSecret"
    >,
    token: UserToken | undefined,
    /** Obtains (and persists) a fresh token; `reason` says why one is needed. */
    private readonly login: (reason: string) => Promise<UserToken>,
  ) {
    this.#token = token;
  }

  /** Response body parsed as JSON. */
  async request(method: "GET" | "POST", url: string): Promise<unknown> {
    return JSON.parse(await this.text(method, url));
  }

  /** Response body exactly as received. */
  async text(method: "GET" | "POST", url: string): Promise<string> {
    while (true) {
      const token = this.#token ?? await this.#renew("No stored iSKI token.");
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: await oauthHeader(method, url, {
            ...this.consumer,
            ...token,
          }),
          Accept: "application/json",
          Origin: "https://iski.cc",
          Referer: "https://iski.cc/",
        },
      });

      if (res.status === 401 && !this.#freshThisRun) {
        await res.body?.cancel();
        await this.#renew("The stored iSKI token was rejected (expired?).");
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(
          `${method} ${new URL(url).pathname} -> HTTP ${res.status}`,
        );
      }
      return res.text();
    }
  }

  async #renew(reason: string): Promise<UserToken> {
    this.#token = await this.login(reason);
    this.#freshThisRun = true;
    return this.#token;
  }
}

/** Reads the token pair stored in the environment (loaded from .env), if complete. */
export function tokenFromEnv(): UserToken | undefined {
  const token = Deno.env.get("ISKI_OAUTH_TOKEN");
  const tokenSecret = Deno.env.get("ISKI_OAUTH_TOKEN_SECRET");
  return token && tokenSecret ? { token, tokenSecret } : undefined;
}
