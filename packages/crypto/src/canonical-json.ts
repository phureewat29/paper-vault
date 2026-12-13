const numberOf = (value: number): string => {
  if (!Number.isFinite(value))
    throw new TypeError(
      "Canonical JSON has no way to write a non-finite number",
    );
  return JSON.stringify(value);
};

const memberOf = ([key, value]: [string, unknown]): string =>
  `${JSON.stringify(key)}:${canonicalJson(value)}`;

const arrayOf = (items: readonly unknown[]): string =>
  `[${items.map((item) => canonicalJson(item ?? null)).join(",")}]`;

const objectOf = (value: object): string =>
  `{${Object.entries(value)
    .filter(([, member]) => member !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(memberOf)
    .join(",")}}`;

const structureOf = (value: object): string =>
  Array.isArray(value) ? arrayOf(value) : objectOf(value);

/**
 * JSON by RFC 8785 (JCS): members sorted by UTF-16 code units, no white
 * space, numbers and strings as ECMAScript writes them. A member whose
 * value is `undefined` is left out, as `JSON.stringify` leaves it out.
 */
export const canonicalJson = (value: unknown): string => {
  switch (typeof value) {
    case "boolean":
    case "string":
      return JSON.stringify(value);
    case "number":
      return numberOf(value);
    case "object":
      return value === null ? "null" : structureOf(value);
    case "undefined":
    case "bigint":
    case "symbol":
    case "function":
      throw new TypeError(
        `Canonical JSON has no way to write a ${typeof value}`,
      );
  }
};

export const canonicalBytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(canonicalJson(value));
