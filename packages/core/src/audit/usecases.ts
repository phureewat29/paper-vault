import type { Instant, Position } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type { DomainEvent, Entry, HashEntry, LedgerBroken } from "./model.ts";
import type { LedgerStore } from "./repositories.ts";
import { map } from "../result.ts";
import { checkEntries, nextEntry, positionOf } from "./services.ts";

export type AuditPorts = {
  readonly ledger: LedgerStore;
  readonly hashEntry: HashEntry;
  readonly clock: () => Instant;
};

// Call it inside the unit of work of the state change it records.
export const record =
  (ports: AuditPorts) =>
  (event: DomainEvent): Position => {
    const entry = nextEntry(
      ports.ledger.head(),
      event,
      ports.clock(),
      ports.hashEntry,
    );
    ports.ledger.append(entry);
    return positionOf(entry);
  };

export type LedgerSummary = {
  readonly entries: number;
  readonly head: Position | undefined;
};

export const verifyLedger =
  (ports: AuditPorts) => (): Result<LedgerSummary, LedgerBroken> => {
    const entries = ports.ledger.all();
    return map(checkEntries(entries, ports.hashEntry), (head) => ({
      entries: entries.length,
      head,
    }));
  };

export const recentEntries =
  (ports: AuditPorts) =>
  (limit: number): readonly Entry[] =>
    ports.ledger.latest(limit);
