import { loginIskiApp, loginIskiCc } from "./chrome_login.ts";
import { Delphi } from "./delphi.ts";
import { DenoStore, requireEnv, saveEnvVars } from "./env.ts";
import { consoleLog } from "./io.ts";
import { runIskiApp } from "./iski_app.ts";
import { IskiApp } from "./iski_app_session.ts";
import { runIskiCc } from "./iski_cc.ts";

/**
 * CLI: exports YOUR iSKI data to out/, from both iSKI platforms, kept separate:
 *
 *   deno task export              both sites
 *   deno task export cc           iski.cc only   (out/iski.cc/)
 *   deno task export app          iski.app only  (out/iski.app/)
 *   --no-share                    never create iski.cc share links
 *   --offline                     only rebuild GPX from out/, no network
 *
 * Raw responses are archived verbatim and GPX files are built from them, with
 * timestamps converted to real UTC (see iski_cc.ts / iski_app.ts). Logins go
 * through a throwaway Chrome profile; tokens/sessions are kept in .env.
 */

const OUT_DIR = "out";

const loginHint =
  "Log in to iSKI in the Chrome window that opens; it closes by itself once you're in.";

function iskiCcClient(profileParent: string): Delphi {
  const token = Deno.env.get("ISKI_OAUTH_TOKEN");
  const tokenSecret = Deno.env.get("ISKI_OAUTH_TOKEN_SECRET");
  return new Delphi(
    {
      consumerKey: requireEnv("ISKI_CONSUMER_KEY"),
      consumerSecret: requireEnv("ISKI_CONSUMER_SECRET"),
    },
    token && tokenSecret ? { token, tokenSecret } : undefined,
    async (reason) => {
      console.info(`${reason} ${loginHint}`);
      const fresh = await loginIskiCc({ profileParent });
      await saveEnvVars({
        ISKI_OAUTH_TOKEN: fresh.token,
        ISKI_OAUTH_TOKEN_SECRET: fresh.tokenSecret,
      });
      console.info("Logged in; token saved to .env.");
      return fresh;
    },
  );
}

function iskiAppClient(profileParent: string): IskiApp {
  return new IskiApp(Deno.env.get("ISKI_APP_COOKIE"), async (reason) => {
    console.info(`${reason} ${loginHint}`);
    const cookie = await loginIskiApp({ profileParent });
    await saveEnvVars({ ISKI_APP_COOKIE: cookie });
    console.info("Logged in; session saved to .env.");
    return cookie;
  });
}

if (import.meta.main) {
  const flags = Deno.args.filter((a) => a.startsWith("--"));
  const sites = Deno.args.filter((a) => !a.startsWith("--"));
  const unknown = [
    ...sites.filter((s) => s !== "cc" && s !== "app"),
    ...flags.filter((f) => f !== "--no-share" && f !== "--offline"),
  ];
  if (unknown.length) {
    console.error(
      `Unknown argument(s): ${
        unknown.join(" ")
      }. Use: [cc] [app] [--no-share] [--offline]`,
    );
    Deno.exit(2);
  }
  const run = sites.length ? sites : ["cc", "app"];
  const offline = flags.includes("--offline");

  await Deno.mkdir(OUT_DIR, { recursive: true });
  const common = { store: new DenoStore(OUT_DIR), log: consoleLog };

  if (run.includes("cc")) {
    await runIskiCc(
      common,
      offline ? undefined : {
        api: iskiCcClient(OUT_DIR),
        allowShare: !flags.includes("--no-share"),
      },
    );
  }
  if (run.includes("app")) {
    if (offline) {
      await runIskiApp(common);
    } else {
      const api = iskiAppClient(OUT_DIR);
      try {
        await api.ensureLoggedIn();
        await runIskiApp(common, api);
      } finally {
        // Keep the (possibly refreshed) session for the next run.
        if (api.cookie) await saveEnvVars({ ISKI_APP_COOKIE: api.cookie });
      }
    }
  }
}
