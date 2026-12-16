import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { Outbox } from "@paper-vault/core/issuance";
import type { IssuanceId } from "@paper-vault/validators";

export const outboxIn = (directory: string): Outbox => {
  const pathOf = (id: IssuanceId): string => join(directory, `${id}.pdf`);
  return {
    pathOf,
    write: (id, issuedPdf) => {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(pathOf(id), issuedPdf, { mode: 0o600 });
    },
    read: (id) =>
      existsSync(pathOf(id))
        ? new Uint8Array(readFileSync(pathOf(id)))
        : undefined,
    remove: (id) => {
      rmSync(pathOf(id), { force: true });
    },
  };
};
