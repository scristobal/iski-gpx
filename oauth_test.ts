import { assertEquals } from "@std/assert";
import OAuth from "oauth-1.0a";
import { createHmac } from "node:crypto";
import { oauthHeader, percentEncode } from "./oauth.ts";

const creds = {
  consumerKey: "xvz1evFS4wEEPTGEFPHBog",
  consumerSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
  token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
  tokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
};
const nonce = "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg";
const timestamp = 1318622958;

/** Header produced by the same library iski.cc uses in the browser. */
function referenceHeader(
  method: string,
  url: string,
  data: Record<string, string> = {},
) {
  const oauth = new OAuth({
    consumer: { key: creds.consumerKey, secret: creds.consumerSecret },
    signature_method: "HMAC-SHA1",
    hash_function: (base: string, key: string) =>
      createHmac("sha1", key).update(base).digest("base64"),
  });
  oauth.getNonce = () => nonce;
  oauth.getTimeStamp = () => timestamp;
  return oauth.toHeader(
    oauth.authorize({ url, method, data }, {
      key: creds.token,
      secret: creds.tokenSecret,
    }),
  ).Authorization;
}

Deno.test("percentEncode follows RFC 3986", () => {
  assertEquals(
    percentEncode("Ladies + Gentlemen!*'()"),
    "Ladies%20%2B%20Gentlemen%21%2A%27%28%29",
  );
});

Deno.test("matches the published Twitter OAuth 1.0a signature example", async () => {
  const header = await oauthHeader(
    "POST",
    "https://api.twitter.com/1.1/statuses/update.json?include_entities=true",
    creds,
    {
      data: { status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
      nonce,
      timestamp,
    },
  );
  assertEquals(
    header.match(/oauth_signature="([^"]+)"/)?.[1],
    percentEncode("hCtSmYh+iHYCEqBWrE7C7hYmtUk="),
  );
});

for (
  const [method, url] of [
    [
      "GET",
      "https://delphi.iski.cc/api/tracks_list_v3.json?selected_season=all&lang=en",
    ],
    ["GET", "https://delphi.iski.cc/api/tracks/6717633/details?lang=en"],
    ["POST", "https://delphi.iski.cc/api/tracks/6717633/share.json"],
  ]
) {
  Deno.test(`matches oauth-1.0a library: ${method} ${url}`, async () => {
    assertEquals(
      await oauthHeader(method, url, creds, { nonce, timestamp }),
      referenceHeader(method, url),
    );
  });
}
