import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import { err, ok } from "@paper-vault/core/result";
import {
  generateKeyPair,
  generateMasterKey,
  mintPrincipalId,
  toBase64Url,
} from "@paper-vault/crypto";
import {
  Instant,
  instantOf,
  MAX_OVERLAY_LINES,
  PrincipalId,
  PrincipalName,
  PrivateKey,
  textLine,
} from "@paper-vault/validators";

const isTimeZone = (timeZone: string): boolean =>
  attempt(() => new Intl.DateTimeFormat("en", { timeZone }))[0] === null;

const OPTIONAL_SLOT = /\{recipient\}|\{expiresAt\}/u;

const KeyFile = z.strictObject({
  masterKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  vaultPrivateKey: PrivateKey,
  /** When the vault key was made, which its certificate says. */
  vaultKeyCreatedAt: Instant,
});
export type KeyFile = z.infer<typeof KeyFile>;

/** What the Operator may change by editing `vault.json`. */
const Settings = z.strictObject({
  /** Whose vault this is. Copies print the name, and their Statements carry the id. */
  principal: z.strictObject({ id: PrincipalId, name: PrincipalName }),
  /**
   * The overlay lines written when an Agent gives none. `{purpose}`,
   * `{recipient}` and `{expiresAt}` stand for those; a line with a recipient
   * or expiry that the request does not give is left out, so one line must
   * have neither.
   */
  defaultCertification: z
    .array(textLine(100))
    .min(1)
    .max(MAX_OVERLAY_LINES)
    .refine(
      (lines) => lines.some((line) => !OPTIONAL_SLOT.test(line)),
      "One line must hold neither {recipient} nor {expiresAt}",
    ),
  /** The zone the copy's dates are written in: the Caption's, and the expiry in the default certification. */
  timeZone: z.string().refine(isTimeZone, "Not an IANA time zone"),
});
export type Settings = z.infer<typeof Settings>;

// The usual Thai form, narrowed to one use: the purpose, whom the copy is handed to, until when, and that it serves nothing else.
const SEED_CERTIFICATION = [
  "สำเนาถูกต้อง",
  "ใช้สำหรับ {purpose} เท่านั้น",
  "ยื่นต่อ {recipient} เท่านั้น",
  "ใช้ได้ถึง {expiresAt} น.",
  "ห้ามนำไปใช้เพื่อการอื่น",
];

export const pathsOf = (home: string) => ({
  database: join(home, "vault.db"),
  keys: join(home, "vault.key"),
  settings: join(home, "vault.json"),
  outbox: join(home, "outbox"),
});

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
};

const writeNewHome = (
  paths: ReturnType<typeof pathsOf>,
  name: string,
): undefined => {
  mkdirSync(paths.outbox, { recursive: true, mode: 0o700 });
  const keys: KeyFile = {
    masterKey: toBase64Url(generateMasterKey()),
    vaultPrivateKey: generateKeyPair().privateKey,
    vaultKeyCreatedAt: instantOf(Date.now()),
  };
  const settings: Settings = {
    principal: { id: mintPrincipalId(), name },
    defaultCertification: SEED_CERTIFICATION,
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  writeJson(paths.keys, keys);
  writeJson(paths.settings, settings);
};

/** Makes a vault home: its master key, its vault key and its settings. Readable by the Operator only. */
export const createVaultHome = (
  home: string,
  principalName: string,
): Result<undefined, { readonly kind: "already_initialized" }> => {
  const paths = pathsOf(home);
  return existsSync(paths.keys)
    ? err({ kind: "already_initialized" })
    : ok(writeNewHome(paths, principalName));
};

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));

export const readVaultHome = (
  home: string,
): Result<
  { readonly keys: KeyFile; readonly settings: Settings },
  { readonly kind: "not_initialized" }
> => {
  const paths = pathsOf(home);
  return existsSync(paths.keys)
    ? ok({
        keys: KeyFile.parse(readJson(paths.keys)),
        settings: Settings.parse(readJson(paths.settings)),
      })
    : err({ kind: "not_initialized" });
};
