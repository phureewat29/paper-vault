import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { attempt } from "es-toolkit";

import type { Result } from "@paper-vault/core/result";
import { all, err, firstBroken, map, ok } from "@paper-vault/core/result";

type FileUnreadable = {
  readonly kind: "file_unreadable";
  readonly path: string;
};

type NewFileRefusal =
  | { readonly kind: "folder_not_found"; readonly path: string }
  | { readonly kind: "folder_unwritable"; readonly path: string }
  | { readonly kind: "file_exists"; readonly path: string };

export const readBytes = (path: string): Result<Uint8Array, FileUnreadable> => {
  const [, bytes] = attempt(() => readFileSync(path));
  return bytes === null
    ? err({ kind: "file_unreadable", path: resolve(path) })
    : ok(new Uint8Array(bytes));
};

export const readEach = (
  paths: readonly string[],
): Result<readonly Uint8Array[], FileUnreadable> => all(paths.map(readBytes));

const isFolder = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const isWritable = (path: string): boolean => {
  const [error] = attempt(() => accessSync(path, constants.W_OK));
  return error === null;
};

// A relative path starts at the working directory.
export const newFileAt = (path: string): Result<string, NewFileRefusal> => {
  const absolute = resolve(path);
  const folder = dirname(absolute);
  return map(
    firstBroken<NewFileRefusal>([
      [!isFolder(folder), { kind: "folder_not_found", path: folder }],
      [!isWritable(folder), { kind: "folder_unwritable", path: folder }],
      [existsSync(absolute), { kind: "file_exists", path: absolute }],
    ]),
    () => absolute,
  );
};

type FileUnwritable<Where> = Where & {
  readonly kind: "file_unwritable";
  readonly path: string;
};

const written = (path: string, content: Uint8Array): boolean => {
  const [error] = attempt(() =>
    writeFileSync(path, content, { flag: "wx", mode: 0o600 }),
  );
  return error === null;
};

/**
 * Never replaces a file (F9). A failure carries `where`, so the caller can
 * still say where the PDF is: bytes the vault did not deliver stay in its
 * outbox.
 */
export const saved = <Where>(
  content: Uint8Array | undefined,
  path: string,
  where: Where,
): Result<string, FileUnwritable<Where>> =>
  content !== undefined && written(path, content)
    ? ok(path)
    : err({ ...where, kind: "file_unwritable", path });
