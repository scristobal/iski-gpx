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

  async request(method: "GET" | "POST", url: string): Promise<unknown> {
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
      return res.json();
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

/**
 * Returns dotenv `text` with each variable set: existing assignments are
 * replaced in place, missing ones appended. Values are single-quoted, which
 * Deno's --env-file reads literally.
 */
export function setEnvVars(text: string, vars: Record<string, string>): string {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  for (const [key, value] of Object.entries(vars)) {
    if (/['\n\r]/.test(value)) {
      throw new Error(`${key} has a value that cannot be stored in .env`);
    }
    const line = `${key}='${value}'`;
    const at = lines.findIndex((l) =>
      new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(l)
    );
    if (at >= 0) lines[at] = line;
    else lines.push(line);
  }
  return lines.join("\n") + "\n";
}

/** Stores the token pair in the env file (created with owner-only permissions). */
export async function saveToken(
  envFile: string,
  token: UserToken,
): Promise<void> {
  let text = "";
  try {
    text = await Deno.readTextFile(envFile);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  await Deno.writeTextFile(
    envFile,
    setEnvVars(text, {
      ISKI_OAUTH_TOKEN: token.token,
      ISKI_OAUTH_TOKEN_SECRET: token.tokenSecret,
    }),
    { mode: 0o600 },
  );
}
