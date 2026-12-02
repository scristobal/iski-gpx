import { exportIskiApp } from "./iski_app.ts";
import { exportIskiCc } from "./iski_cc.ts";

/**
 * Exports YOUR iSKI data to disk, from both iSKI platforms, kept separate:
 *
 *   deno task export              both sites
 *   deno task export cc           iski.cc only   (out/iski.cc/)
 *   deno task export app          iski.app only  (out/iski.app/)
 *   --no-share                    never create iski.cc share links
 *   --offline                     only rebuild GPX from out/, no network
 *
 * Raw responses are archived verbatim and GPX files are built from them, with
 * timestamps converted to real UTC (see iski_cc.ts / iski_app.ts).
 */

const PROFILE_PARENT = "out";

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

  await Deno.mkdir(PROFILE_PARENT, { recursive: true });
  if (run.includes("cc")) {
    await exportIskiCc({
      allowShare: !flags.includes("--no-share"),
      profileParent: PROFILE_PARENT,
      offline,
    });
  }
  if (run.includes("app")) {
    await exportIskiApp({ profileParent: PROFILE_PARENT, offline });
  }
}
