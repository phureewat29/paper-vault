import type { Actor, Hash, Instant } from "@paper-vault/validators";

type Detail =
  | string
  | number
  | boolean
  | null
  | readonly Detail[]
  | { readonly [key: string]: Detail | undefined };

export type DomainEvent = {
  readonly type: string;
  readonly actor: Actor;
  readonly details: Readonly<Record<string, Detail | undefined>>;
};

/** What an Entry's hash covers. */
export type EntryContent = {
  readonly index: number;
  readonly previousHash: Hash;
  readonly event: DomainEvent;
  readonly recordedAt: Instant;
};

export type Entry = EntryContent & { readonly hash: Hash };

/** A place in the Ledger. */
export type Position = { readonly index: number; readonly entryHash: Hash };

export type LedgerBroken = {
  readonly kind: "ledger_broken";
  readonly index: number;
};

export type HashEntry = (content: EntryContent) => Hash;
