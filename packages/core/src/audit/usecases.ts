import type { Instant } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  DomainEvent,
  Entry,
  HashEntry,
  LedgerBroken,
  Position,
} from "./model.ts";
import type { LedgerStore } from "./repositories.ts";
import { map } from "../result.ts";
import { checkEntries, nextEntry } from "./services.ts";

export type AuditPorts = {
  readonly ledger: LedgerStore;
  readonly hashEntry: HashEntry;
  readonly clock: () => Instant;
};

// Call it inside the unit of work of the state change it records.
export const record =
  (ports: AuditPorts) =>
  (event: DomainEvent): void => {
    ports.ledger.append(
      nextEntry(ports.ledger.head(), event, ports.clock(), ports.hashEntry),
    );
  };

type LedgerSummary = {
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
