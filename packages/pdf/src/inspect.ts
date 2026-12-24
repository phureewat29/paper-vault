import { EncryptedPDFError, PDFDocument } from "@cantoo/pdf-lib";
import { attemptAsync } from "es-toolkit";

import type { Format } from "@paper-vault/validators";

import { embedFile } from "./compose.ts";

/** Whether a file can be copied. */
type Inspection = {
  readonly condition: "readable" | "encrypted" | "unreadable";
};

/** Tries the same embedding composeBody does, so "readable" means composeBody will not throw on it. */
export const inspect = async (
  format: Format,
  content: Uint8Array,
): Promise<Inspection> => {
  const [error, pageCount] = await attemptAsync(async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const pages = await embedFile(doc, {
      format,
      content,
      realWidthMm: undefined,
      portrait: undefined,
    });
    await doc.flush();
    return pages.length;
  });
  const refused =
    error instanceof EncryptedPDFError ? "encrypted" : "unreadable";
  return { condition: pageCount ? "readable" : refused };
};
