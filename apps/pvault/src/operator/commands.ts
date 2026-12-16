import { z } from "zod";

import type { Actor, Verdict } from "@paper-vault/validators";
import type { Vault } from "@paper-vault/vault";
import {
  grantsOf,
  listAgents,
  registerAgent,
  revokeAgent,
  setGrant,
} from "@paper-vault/core/access";
import { recentEntries, verifyLedger } from "@paper-vault/core/audit";
import {
  capture,
  createPrincipal,
  deposit,
  listHandwrittenSignatures,
  listPrincipals,
  listSourceDocuments,
} from "@paper-vault/core/custody";
import {
  exportIssuedPdf,
  listIssuances,
  readIssuance,
  revoke,
} from "@paper-vault/core/issuance";
import { gen, genAsync, match, unwrap } from "@paper-vault/core/result";
import {
  verifyOffline,
  verifyWithRegistry,
} from "@paper-vault/core/verification";
import {
  AgentId,
  Capability,
  IssuanceId,
  Label,
  MAX_SIDES,
  PrincipalId,
  PrincipalKind,
  PrincipalName,
  PublicKey,
  SourceDocumentKind,
  textLine,
} from "@paper-vault/validators";
import {
  createVaultHome,
  offlinePorts,
  openVault,
  serve,
} from "@paper-vault/vault";

import type { Command, Outcome, Rejection } from "../outcome.ts";
import { env } from "../../env.ts";
import { newFileAt, readBytes, readEach, saved } from "../files.ts";
import {
  checked,
  command,
  done,
  failed,
  outcomeOf,
  strings,
} from "../outcome.ts";
import { drawOnPad } from "./signature-pad.ts";
import { confirmed, drawingOf } from "./signature-review.ts";

const OPERATOR: Actor = { kind: "operator" };

const None = z.object({});
const OfPrincipal = z.object({ principal: PrincipalId });
const One = <Id extends z.ZodType>(id: Id) => z.object({ _: z.tuple([id]) });
const Captured = z.object({ principal: PrincipalId, label: Label });

const noVault = (rejection: Rejection): Outcome =>
  failed({ ...rejection, home: env.PVAULT_HOME });

const withVault = async (
  run: (vault: Vault) => Outcome | Promise<Outcome>,
): Promise<Outcome> =>
  match(openVault(env.PVAULT_HOME), {
    ok: async (vault) => {
      try {
        return await run(vault);
      } finally {
        vault.close();
      }
    },
    err: noVault,
  });

const judged = (verdict: Verdict): Outcome => checked(verdict, verdict.valid);

const describe = ({ home, vaultKeyId, vaultKey, settings }: Vault) => ({
  home,
  vaultKeyId,
  vaultKey,
  settings,
});

// They run in this process against the vault's own files: none has a route (A7).
export const operatorCommands: Readonly<Record<string, Command>> = {
  init: command({}, None, () =>
    match(createVaultHome(env.PVAULT_HOME), {
      ok: () => withVault((vault) => done(describe(vault))),
      err: noVault,
    }),
  ),
  info: command({}, None, () => withVault((vault) => done(describe(vault)))),
  serve: command(
    strings("host", "port"),
    z.object({
      host: z.string().default(env.PVAULT_HOST),
      port: z.coerce.number().int().min(0).max(65535).default(env.PVAULT_PORT),
    }),
    async (address) =>
      match(openVault(env.PVAULT_HOME), {
        ok: async ({ ports, vaultKeyId }) => {
          const { url } = await serve(ports, address);
          return done({ listening: url, vaultKeyId });
        },
        err: noVault,
      }),
  ),

  "agent add": command(
    strings("name", "key"),
    z.object({ name: Label, key: PublicKey }),
    ({ name, key }) =>
      withVault(({ ports }) =>
        outcomeOf(registerAgent(ports.access)({ name, publicKey: key })),
      ),
  ),
  "agent list": command({}, None, () =>
    withVault(({ ports }) =>
      done(
        listAgents(ports.access)().map((agent) => ({
          ...agent,
          grants: grantsOf(ports.access)(agent.id),
        })),
      ),
    ),
  ),
  "agent revoke": command({}, One(AgentId), ({ _: [agentId] }) =>
    withVault(({ ports }) => outcomeOf(revokeAgent(ports.access)(agentId))),
  ),
  grant: command(
    {},
    z.object({ _: z.tuple([AgentId, PrincipalId]).rest(Capability) }),
    ({ _: [agentId, principalId, ...capabilities] }) =>
      withVault(({ ports }) =>
        outcomeOf(
          setGrant(ports.access)({ agentId, principalId, capabilities }),
        ),
      ),
  ),

  "principal add": command(
    strings("kind", "name"),
    z.object({ kind: PrincipalKind, name: PrincipalName }),
    (described) =>
      withVault(({ ports }) =>
        done(createPrincipal(ports.custody)(OPERATOR, described)),
      ),
  ),
  "principal list": command({}, None, () =>
    withVault(({ ports }) => done(listPrincipals(ports.custody)())),
  ),

  "document add": command(
    strings("principal", "kind", "label"),
    z.object({
      principal: PrincipalId,
      kind: SourceDocumentKind,
      label: Label,
      _: z.array(z.string()).min(1).max(MAX_SIDES),
    }),
    ({ principal, kind, label, _: paths }) =>
      match(readEach(paths), {
        ok: (contents) =>
          withVault(async ({ ports }) =>
            outcomeOf(
              await deposit(ports.custody)(OPERATOR, {
                principalId: principal,
                kind,
                label,
                contents,
              }),
            ),
          ),
        err: failed,
      }),
  ),
  "document list": command(strings("principal"), OfPrincipal, ({ principal }) =>
    withVault(({ ports }) =>
      outcomeOf(listSourceDocuments(ports.custody)(OPERATOR, principal)),
    ),
  ),

  "signature add": command(
    strings("principal", "label", "preview"),
    Captured.extend({
      preview: z.string().optional(),
      _: z.tuple([z.string()]),
    }),
    async ({ principal, label, preview, _: [path] }) =>
      match(
        await genAsync(async function* () {
          const content = yield* unwrap(readBytes(path));
          const drawing = yield* unwrap(await drawingOf(content, path));
          return yield* unwrap(await confirmed(drawing, label, preview));
        }),
        {
          ok: (drawing) =>
            withVault(({ ports }) =>
              outcomeOf(
                capture(ports.custody)(OPERATOR, {
                  principalId: principal,
                  label,
                  drawing,
                }),
              ),
            ),
          err: failed,
        },
      ),
  ),
  "signature pad": command(
    strings("principal", "label"),
    Captured,
    async ({ principal, label }) =>
      match(
        await drawOnPad((url) => {
          process.stderr.write(`${JSON.stringify({ open: url })}\n`);
        }),
        {
          ok: (paths) =>
            withVault(({ ports }) =>
              outcomeOf(
                capture(ports.custody)(OPERATOR, {
                  principalId: principal,
                  label,
                  drawing: { via: "pad", paths },
                }),
              ),
            ),
          err: failed,
        },
      ),
  ),
  "signature list": command(
    strings("principal"),
    OfPrincipal,
    ({ principal }) =>
      withVault(({ ports }) =>
        outcomeOf(
          listHandwrittenSignatures(ports.custody)(OPERATOR, principal),
        ),
      ),
  ),

  "issuance list": command(strings("principal"), OfPrincipal, ({ principal }) =>
    withVault(({ ports }) =>
      outcomeOf(listIssuances(ports.issuance)(OPERATOR, principal)),
    ),
  ),
  "issuance show": command({}, One(IssuanceId), ({ _: [issuanceId] }) =>
    withVault(({ ports }) =>
      outcomeOf(readIssuance(ports.issuance)(OPERATOR, issuanceId)),
    ),
  ),
  "issuance export": command(
    strings("out"),
    One(IssuanceId).extend({ out: z.string().optional() }),
    ({ _: [issuanceId], out }) =>
      withVault(({ ports }) =>
        outcomeOf(
          gen(function* () {
            const path = yield* unwrap(newFileAt(out ?? `${issuanceId}.pdf`));
            const { outboxPath, content } = yield* unwrap(
              exportIssuedPdf(ports.issuance)(OPERATOR, issuanceId),
            );
            const savedTo = yield* unwrap(
              saved(content, path, { issuanceId, outboxPath }),
            );
            return { outboxPath, savedTo };
          }),
        ),
      ),
  ),
  "issuance revoke": command(
    strings("reason"),
    One(IssuanceId).extend({ reason: textLine(500) }),
    ({ _: [issuanceId], reason }) =>
      withVault(({ ports }) =>
        outcomeOf(revoke(ports.issuance)(OPERATOR, { issuanceId, reason })),
      ),
  ),

  "audit verify": command({}, None, () =>
    withVault(({ ports }) =>
      match(verifyLedger(ports.audit)(), {
        ok: (summary) => checked({ valid: true, ...summary }, true),
        err: (broken) => checked({ valid: false, ...broken }, false),
      }),
    ),
  ),
  "audit log": command(
    strings("limit"),
    z.object({ limit: z.coerce.number().int().min(1).default(20) }),
    ({ limit }) =>
      withVault(({ ports }) => done(recentEntries(ports.audit)(limit))),
  ),

  verify: command(
    { offline: { type: "boolean" } },
    z.object({ offline: z.boolean().default(false), _: z.tuple([z.string()]) }),
    ({ offline, _: [path] }) =>
      match(readBytes(path), {
        ok: (file) =>
          offline
            ? judged(verifyOffline(offlinePorts)(file))
            : withVault(({ ports }) =>
                verifyWithRegistry(ports.verification)(file).then(judged),
              ),
        err: failed,
      }),
  ),
};
