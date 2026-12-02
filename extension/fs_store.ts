/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { Store } from "../io.ts";

/** Store writing into a folder the user picked (File System Access API). */
export class FsStore implements Store {
  #dirs = new Map<string, Promise<FileSystemDirectoryHandle>>();

  constructor(private readonly root: FileSystemDirectoryHandle) {}

  #dir(parts: string[], create: boolean): Promise<FileSystemDirectoryHandle> {
    const key = parts.join("/");
    const cached = this.#dirs.get(key);
    if (cached) return cached;
    const handle = parts.reduce<Promise<FileSystemDirectoryHandle>>(
      async (parent, name) =>
        (await parent).getDirectoryHandle(name, { create }),
      Promise.resolve(this.root),
    );
    // Only remember directories known to exist.
    if (create) this.#dirs.set(key, handle);
    return handle;
  }

  async #file(path: string, create: boolean): Promise<FileSystemFileHandle> {
    const parts = path.split("/");
    const name = parts.pop()!;
    return (await this.#dir(parts, create)).getFileHandle(name, { create });
  }

  async readText(path: string) {
    try {
      return await (await (await this.#file(path, false)).getFile()).text();
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async exists(path: string) {
    try {
      await this.#file(path, false);
      return true;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  }

  async writeText(path: string, text: string) {
    await this.#write(path, text);
  }

  async writeBytes(path: string, bytes: Uint8Array) {
    await this.#write(path, bytes);
  }

  async #write(path: string, data: string | Uint8Array) {
    const writable = await (await this.#file(path, true)).createWritable();
    await writable.write(data as FileSystemWriteChunkType);
    await writable.close();
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof DOMException &&
    (e.name === "NotFoundError" || e.name === "TypeMismatchError");
}

declare global {
  interface Window {
    showDirectoryPicker?(
      options?: { id?: string; mode?: "read" | "readwrite" },
    ): Promise<FileSystemDirectoryHandle>;
  }
}

export const canPickFolders = () =>
  typeof globalThis.window?.showDirectoryPicker === "function";

export function pickFolder(): Promise<FileSystemDirectoryHandle> {
  // deno-lint-ignore no-window -- browser code
  return window.showDirectoryPicker!({ id: "iski-export", mode: "readwrite" });
}
