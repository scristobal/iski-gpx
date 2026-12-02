import {
  assertEquals,
  assertMatch,
  assertRejects,
  assertThrows,
} from "@std/assert";
import { Delphi } from "./delphi.ts";
import { setEnvVars } from "./env.ts";

// ------------------------------------------------------------- setEnvVars

Deno.test("setEnvVars replaces existing assignments and keeps everything else", () => {
  const before = [
    "# comment",
    "ISKI_CONSUMER_KEY=abc",
    "ISKI_OAUTH_TOKEN=",
    "export ISKI_OAUTH_TOKEN_SECRET='old'",
    "",
  ].join("\n");
  assertEquals(
    setEnvVars(before, {
      ISKI_OAUTH_TOKEN: "t1",
      ISKI_OAUTH_TOKEN_SECRET: "s1",
    }),
    [
      "# comment",
      "ISKI_CONSUMER_KEY=abc",
      "ISKI_OAUTH_TOKEN='t1'",
      "ISKI_OAUTH_TOKEN_SECRET='s1'",
      "",
    ].join("\n"),
  );
});

Deno.test("setEnvVars appends missing variables, also to an empty file", () => {
  assertEquals(setEnvVars("A=1", { B: "2" }), "A=1\nB='2'\n");
  assertEquals(setEnvVars("", { B: "2" }), "B='2'\n");
});

Deno.test("setEnvVars does not touch variables that merely share a prefix", () => {
  assertEquals(
    setEnvVars("ISKI_OAUTH_TOKEN_SECRET=x\n", { ISKI_OAUTH_TOKEN: "t" }),
    "ISKI_OAUTH_TOKEN_SECRET=x\nISKI_OAUTH_TOKEN='t'\n",
  );
});

Deno.test("setEnvVars refuses values it cannot quote", () => {
  assertThrows(() => setEnvVars("", { A: "it's" }));
  assertThrows(() => setEnvVars("", { A: "a\nb" }));
});

// ------------------------------------------------------------------ Delphi

const consumer = { consumerKey: "ck", consumerSecret: "cs" };
const URL_ =
  "https://delphi.iski.cc/api/tracks_list_v3.json?selected_season=all&lang=en";

/** Replaces fetch with a scripted one; records the oauth_token of each call. */
function withFetch(
  statuses: number[],
  fn: (tokensSeen: string[]) => Promise<void>,
): () => Promise<void> {
  return async () => {
    const original = globalThis.fetch;
    const tokensSeen: string[] = [];
    globalThis.fetch = ((_url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      tokensSeen.push(auth.match(/oauth_token="([^"]*)"/)![1]);
      const status = statuses.shift() ?? 500;
      return Promise.resolve(
        new Response(JSON.stringify({ ok: status === 200 }), { status }),
      );
    }) as typeof fetch;
    try {
      await fn(tokensSeen);
    } finally {
      globalThis.fetch = original;
    }
  };
}

function fakeLogin() {
  const reasons: string[] = [];
  const login = (reason: string) => {
    reasons.push(reason);
    return Promise.resolve({
      token: `fresh${reasons.length}`,
      tokenSecret: "s",
    });
  };
  return { reasons, login };
}

Deno.test(
  "valid stored token: no login",
  withFetch([200], async (tokensSeen) => {
    const { reasons, login } = fakeLogin();
    const api = new Delphi(
      consumer,
      { token: "stored", tokenSecret: "s" },
      login,
    );
    assertEquals(await api.request("GET", URL_), { ok: true });
    assertEquals(tokensSeen, ["stored"]);
    assertEquals(reasons.length, 0);
  }),
);

Deno.test(
  "no stored token: logs in before the first request",
  withFetch([200], async (tokensSeen) => {
    const { reasons, login } = fakeLogin();
    const api = new Delphi(consumer, undefined, login);
    await api.request("GET", URL_);
    assertEquals(tokensSeen, ["fresh1"]);
    assertMatch(reasons[0], /No stored/);
  }),
);

Deno.test(
  "expired stored token: logs in once and retries with the new token",
  withFetch([401, 200, 200], async (tokensSeen) => {
    const { reasons, login } = fakeLogin();
    const api = new Delphi(
      consumer,
      { token: "stored", tokenSecret: "s" },
      login,
    );
    await api.request("GET", URL_);
    await api.request("GET", URL_);
    assertEquals(tokensSeen, ["stored", "fresh1", "fresh1"]);
    assertEquals(reasons.length, 1);
    assertMatch(reasons[0], /rejected/);
  }),
);

Deno.test(
  "401 with a token from this run's login is an error, not a login loop",
  withFetch([401, 401], async () => {
    const { reasons, login } = fakeLogin();
    const api = new Delphi(
      consumer,
      { token: "stored", tokenSecret: "s" },
      login,
    );
    await assertRejects(() => api.request("GET", URL_), Error, "HTTP 401");
    assertEquals(reasons.length, 1);
  }),
);

Deno.test(
  "other HTTP errors do not trigger a login",
  withFetch([500], async () => {
    const { reasons, login } = fakeLogin();
    const api = new Delphi(
      consumer,
      { token: "stored", tokenSecret: "s" },
      login,
    );
    await assertRejects(() => api.request("GET", URL_), Error, "HTTP 500");
    assertEquals(reasons.length, 0);
  }),
);
