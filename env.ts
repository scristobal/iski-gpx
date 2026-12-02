/** Small file helpers shared by the exporters. */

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

export async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`${name} is not set (see README, put it in .env).`);
  }
  return value;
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
