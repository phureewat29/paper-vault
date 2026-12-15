import { EncryptedPDFError, PDFDocument } from "@cantoo/pdf-lib";
import { attemptAsync } from "es-toolkit";

import type { Format } from "@paper-vault/validators";

import type { Size } from "./layout.ts";
import { embedFile } from "./compose.ts";

/** Whether a file can be copied and, when it can, the upright size of its first page or image in its own units. */
type Inspection =
  | ({ readonly condition: "readable" } & Size)
  | { readonly condition: "encrypted" }
  | { readonly condition: "unreadable" };

/** Tries the same embedding composeBody does, so "readable" means composeBody will not throw on it. */
export const inspect = async (
  format: Format,
  content: Uint8Array,
): Promise<Inspection> => {
  const [error, first] = await attemptAsync(async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const pages = await embedFile(doc, {
      format,
      content,
      realWidthMm: undefined,
      portrait: undefined,
    });
    await doc.flush();
    return pages.at(0)?.size;
  });
  return first === null || first === undefined
    ? {
        condition:
          error instanceof EncryptedPDFError ? "encrypted" : "unreadable",
      }
    : { condition: "readable", ...first };
};
