/**
 * Platform-neutral I/O contracts shared by the exporters, so the same code
 * runs in the Deno CLI (files under out/) and in the Chrome extension (a
 * folder picked by the user).
 */

/** Archive storage; paths are relative, e.g. "iski.cc/raw/123.share.json". */
export interface Store {
  readText(path: string): Promise<string | undefined>;
  exists(path: string): Promise<boolean>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
}

export interface Log {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /** Optional progress of the current phase. */
  progress?(phase: string, done: number, total: number): void;
}

export const consoleLog: Log = {
  info: (m) => console.info(m),
  warn: (m) => console.warn(m),
  error: (m) => console.error(m),
};

/** In-memory store, for tests. */
export class MemoryStore implements Store {
  readonly files = new Map<string, string | Uint8Array>();
  readText(path: string) {
    const v = this.files.get(path);
    return Promise.resolve(
      v === undefined
        ? undefined
        : typeof v === "string"
        ? v
        : new TextDecoder().decode(v),
    );
  }
  exists(path: string) {
    return Promise.resolve(this.files.has(path));
  }
  writeText(path: string, text: string) {
    this.files.set(path, text);
    return Promise.resolve();
  }
  writeBytes(path: string, bytes: Uint8Array) {
    this.files.set(path, bytes);
    return Promise.resolve();
  }
}

export function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "issues" in e && Array.isArray(e.issues)) {
    // zod: one line per issue instead of a JSON dump
    return e.issues.map((i: { path: unknown[]; message: string }) =>
      `${i.path.join(".") || "(root)"}: ${i.message}`
    ).join("; ");
  }
  return e instanceof Error ? e.message : String(e);
}

/** GET a URL and return its body as text; throws on HTTP errors. */
export async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GET ${new URL(url).pathname} -> HTTP ${res.status}`);
  }
  return res.text();
}

/** GET a URL and return its body as bytes; throws on HTTP errors. */
export async function getBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GET ${new URL(url).pathname} -> HTTP ${res.status}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}
