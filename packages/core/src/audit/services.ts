import type { Instant, Position } from "@paper-vault/validators";
import { ZERO_HASH } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  DomainEvent,
  Entry,
  EntryContent,
  HashEntry,
  LedgerBroken,
} from "./model.ts";
import { andThen, err, ok } from "../result.ts";

export const positionOf = (entry: Entry): Position => ({
  index: entry.index,
  entryHash: entry.hash,
});

const contentAfter = (
  head: Position | undefined,
  event: DomainEvent,
  recordedAt: Instant,
): EntryContent => ({
  index: head === undefined ? 0 : head.index + 1,
  previousHash: head?.entryHash ?? ZERO_HASH,
  event,
  recordedAt,
});

export const nextEntry = (
  head: Position | undefined,
  event: DomainEvent,
  recordedAt: Instant,
  hashEntry: HashEntry,
): Entry => {
  const content = contentAfter(head, event, recordedAt);
  return { ...content, hash: hashEntry(content) };
};

const follows = (
  head: Position | undefined,
  entry: Entry,
  hashEntry: HashEntry,
): boolean => {
  const expected = contentAfter(head, entry.event, entry.recordedAt);
  return (
    entry.index === expected.index &&
    entry.previousHash === expected.previousHash &&
    entry.hash === hashEntry(expected)
  );
};

/** Folds the Ledger from its first Entry and returns its head, or the first Entry that does not follow. */
export const checkEntries = (
  entries: readonly Entry[],
  hashEntry: HashEntry,
): Result<Position | undefined, LedgerBroken> =>
  entries.reduce<Result<Position | undefined, LedgerBroken>>(
    (head, entry) =>
      andThen(head, (position) =>
        follows(position, entry, hashEntry)
          ? ok(positionOf(entry))
          : err({ kind: "ledger_broken", index: entry.index }),
      ),
    ok(undefined),
  );
