export const toBase64Url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64url");

export const fromBase64Url = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, "base64url"));

export const toBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64");

export const fromBase64 = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, "base64"));

export const equalBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  Buffer.compare(left, right) === 0;
