/**
 * Minimal OAuth 1.0a (HMAC-SHA1) request signing, compatible with the
 * `oauth-1.0a` library the iski.cc web app uses to talk to delphi.iski.cc.
 *
 * Every request gets its own nonce, timestamp and signature, so unlike a
 * header copied from the browser's dev tools it works for any URL.
 */

export interface OAuthCredentials {
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
}

/** RFC 3986 percent-encoding, as required by OAuth 1.0a. */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

async function hmacSha1Base64(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

export interface SignOptions {
  /** Form-encoded body parameters, which take part in the signature. */
  data?: Record<string, string>;
  /** Overrides for deterministic tests. */
  nonce?: string;
  timestamp?: number;
}

/** Builds the `Authorization: OAuth ...` header value for one request. */
export async function oauthHeader(
  method: string,
  url: string,
  creds: OAuthCredentials,
  { data = {}, nonce, timestamp }: SignOptions = {},
): Promise<string> {
  const u = new URL(url);

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: creds.consumerKey,
    oauth_nonce: nonce ?? crypto.randomUUID().replaceAll("-", ""),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_token: creds.token,
    oauth_version: "1.0",
  };

  const params = [
    ...u.searchParams.entries(),
    ...Object.entries(data),
    ...Object.entries(oauthParams),
  ].map(([k, v]) => [percentEncode(k), percentEncode(v)] as const)
    .sort(([ak, av], [bk, bv]) =>
      ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0
    );

  const baseString = [
    method.toUpperCase(),
    percentEncode(`${u.protocol}//${u.host}${u.pathname}`),
    percentEncode(params.map(([k, v]) => `${k}=${v}`).join("&")),
  ].join("&");

  const signingKey = `${percentEncode(creds.consumerSecret)}&${
    percentEncode(creds.tokenSecret)
  }`;

  const signed = {
    ...oauthParams,
    oauth_signature: await hmacSha1Base64(signingKey, baseString),
  };

  return "OAuth " +
    Object.keys(signed).sort()
      .map((k) =>
        `${percentEncode(k)}="${
          percentEncode(signed[k as keyof typeof signed])
        }"`
      )
      .join(", ");
}
