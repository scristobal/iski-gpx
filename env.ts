/** Deno-only helpers for the CLI: .env handling and an on-disk Store. */

import { dirname, join } from "@std/path";
import type { Store } from "./io.ts";

export const ENV_FILE = ".env";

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

/** Updates variables in the env file (created with owner-only permissions). */
export async function saveEnvVars(
  vars: Record<string, string>,
  envFile = ENV_FILE,
): Promise<void> {
  const text = (await readTextIfExists(envFile)) ?? "";
  await Deno.writeTextFile(envFile, setEnvVars(text, vars), { mode: 0o600 });
}

export async function readTextIfExists(
  path: string,
): Promise<string | undefined> {
  try {
    return await Deno.readTextFile(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return undefined;
    throw e;
  }
}

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`${name} is not set; put it in .env (see .env.example).`);
  }
  return value;
}

/** Store backed by a directory on disk. */
export class DenoStore implements Store {
  constructor(private readonly root: string) {}

  readText(path: string) {
    return readTextIfExists(join(this.root, path));
  }

  async exists(path: string) {
    try {
      await Deno.stat(join(this.root, path));
      return true;
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return false;
      throw e;
    }
  }

  async writeText(path: string, text: string) {
    const file = join(this.root, path);
    await Deno.mkdir(dirname(file), { recursive: true });
    await Deno.writeTextFile(file, text);
  }

  async writeBytes(path: string, bytes: Uint8Array) {
    const file = join(this.root, path);
    await Deno.mkdir(dirname(file), { recursive: true });
    await Deno.writeFile(file, bytes);
  }
}
