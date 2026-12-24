import { resolve } from "node:path";
import { z } from "zod";

import type { Actor } from "@paper-vault/validators";
import type { Vault } from "@paper-vault/vault";
import {
  listAgentKeys,
  registerAgentKey,
  revokeAgentKey,
} from "@paper-vault/core/access";
import { recentEntries, verifyLedger } from "@paper-vault/core/audit";
import {
  capture,
  deposit,
  listHandwrittenSignatures,
  listSourceDocuments,
  removeHandwrittenSignature,
} from "@paper-vault/core/custody";
import {
  exportIssuedPdf,
  listIssuances,
  readIssuance,
  revoke,
} from "@paper-vault/core/issuance";
import { err, gen, genAsync, match, unwrap } from "@paper-vault/core/result";
import {
  verifyOffline,
  verifyWithRegistry,
} from "@paper-vault/core/verification";
import { isOnCurve } from "@paper-vault/crypto";
import {
  HandwrittenSignatureId,
  IssuanceId,
  KeyId,
  Label,
  PrincipalName,
  PublicKey,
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
  DEPOSIT,
  done,
  failed,
  FilePath,
  judged,
  outcomeOf,
  Reason,
  strings,
} from "../outcome.ts";
import { verificationInstructionsFor } from "../verification-instructions.ts";
import { NAME_NEEDED, serviceOf, setUp } from "./init.ts";
import {
  installService,
  logOf,
  serveDetached,
  serviceNameOf,
  uninstallService,
} from "./service.ts";
import { drawOnPad } from "./signature-pad.ts";
import { confirmed, drawingOf } from "./signature-review.ts";

const OPERATOR: Actor = { kind: "operator" };

const noVault = (rejection: Rejection): Outcome =>
  failed({ ...rejection, home: env.PVAULT_HOME });

const withVault = async (
  run: (vault: Vault) => Outcome | Promise<Outcome>,
  missing: (rejection: Rejection) => Outcome = noVault,
): Promise<Outcome> =>
  match(openVault(env.PVAULT_HOME), {
    ok: async (vault) => {
      try {
        return await run(vault);
      } finally {
        vault.close();
      }
    },
    err: missing,
  });

const described = ({ home, vaultKeyId, settings }: Vault) => ({
  home,
  vaultKeyId,
  verificationInstructions: verificationInstructionsFor(vaultKeyId),
  settings,
});

// They run in this process against the vault's own files: none has a route (A7).
export const operatorCommands: Readonly<Record<string, Command>> = {
  init: command(
    { ...strings("name"), "vault-only": { type: "boolean" } },
    {
      name: PrincipalName.optional(),
      "vault-only": z.boolean().default(false),
    },
    ({ name, "vault-only": vaultOnly }) => {
      const created =
        name === undefined
          ? err(NAME_NEEDED)
          : createVaultHome(env.PVAULT_HOME, name);
      return vaultOnly
        ? match(created, {
            ok: () => withVault((vault) => done(described(vault))),
            err: noVault,
          })
        : withVault(
            async (vault) =>
              match(await setUp(vault, name), {
                ok: (setup) => checked(setup, setup.ready),
                err: failed,
              }),
            () => failed(NAME_NEEDED),
          );
    },
  ),
  info: command({}, {}, () => withVault((vault) => done(described(vault)))),
  "service install": command({}, {}, () =>
    withVault(async ({ home }) =>
      outcomeOf(await installService(serviceOf(home))),
    ),
  ),
  "service uninstall": command({}, {}, async () => {
    const home = resolve(env.PVAULT_HOME);
    return match(await uninstallService(home), {
      ok: () => done({ uninstalled: serviceNameOf(home) }),
      err: failed,
    });
  }),
  serve: command(
    { ...strings("home", "host", "port"), detach: { type: "boolean" } },
    {
      home: FilePath.default(resolve(env.PVAULT_HOME)),
      host: z.string().default(env.PVAULT_HOST),
      port: z.coerce.number().int().min(0).max(65535).default(env.PVAULT_PORT),
      detach: z.boolean().default(false),
    },
    async ({ home, host, port, detach }) => {
      if (detach) {
        serveDetached({
          home,
          port,
          node: process.execPath,
          script: process.argv[1] ?? "",
        });
        return done({ log: logOf(home) });
      }
      return match(openVault(home), {
        ok: async ({ ports, vaultKeyId }) => {
          const { url } = await serve(ports, { host, port });
          return done({ listening: url, vaultKeyId });
        },
        err: (rejection) => failed({ ...rejection, home }),
      });
    },
  ),

  "key add": command(
    strings("name", "key"),
    {
      name: Label,
      key: PublicKey.refine(isOnCurve, "Not a public key on the P-256 curve"),
    },
    ({ name, key }) =>
      withVault(({ ports }) =>
        outcomeOf(registerAgentKey(ports.access)({ name, publicKey: key })),
      ),
  ),
  "key list": command({}, {}, () =>
    withVault(({ ports }) => done(listAgentKeys(ports.access)())),
  ),
  "key revoke": command({}, { _: z.tuple([KeyId]) }, ({ _: [keyId] }) =>
    withVault(({ ports }) => outcomeOf(revokeAgentKey(ports.access)(keyId))),
  ),

  "document add": command(
    strings("kind", "label"),
    DEPOSIT,
    ({ kind, label, _: paths }) =>
      match(readEach(paths), {
        ok: (contents) =>
          withVault(async ({ ports }) =>
            outcomeOf(
              await deposit(ports.custody)(OPERATOR, {
                kind,
                label,
                contents,
              }),
            ),
          ),
        err: failed,
      }),
  ),
  "document list": command({}, {}, () =>
    withVault(({ ports }) => done(listSourceDocuments(ports.custody)())),
  ),

  "signature add": command(
    strings("label", "preview"),
    {
      label: Label,
      preview: z.string().optional(),
      _: z.tuple([FilePath]),
    },
    async ({ label, preview, _: [path] }) =>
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
    strings("label"),
    { label: Label },
    async ({ label }) =>
      match(
        await drawOnPad((url) => {
          process.stderr.write(`${JSON.stringify({ open: url })}\n`);
        }),
        {
          ok: (paths) =>
            withVault(({ ports }) =>
              outcomeOf(
                capture(ports.custody)(OPERATOR, {
                  label,
                  drawing: { via: "pad", paths },
                }),
              ),
            ),
          err: failed,
        },
      ),
  ),
  "signature list": command({}, {}, () =>
    withVault(({ ports }) => done(listHandwrittenSignatures(ports.custody)())),
  ),
  "signature remove": command(
    {},
    { _: z.tuple([HandwrittenSignatureId]) },
    ({ _: [id] }) =>
      withVault(({ ports }) =>
        outcomeOf(removeHandwrittenSignature(ports.custody)(OPERATOR, id)),
      ),
  ),

  "issuance list": command({}, {}, () =>
    withVault(({ ports }) => done(listIssuances(ports.issuance)())),
  ),
  "issuance show": command(
    {},
    { _: z.tuple([IssuanceId]) },
    ({ _: [issuanceId] }) =>
      withVault(({ ports }) =>
        outcomeOf(readIssuance(ports.issuance)(issuanceId)),
      ),
  ),
  "issuance export": command(
    strings("out"),
    { _: z.tuple([IssuanceId]), out: z.string().optional() },
    ({ _: [issuanceId], out }) =>
      withVault(({ ports }) =>
        outcomeOf(
          gen(function* () {
            const path = yield* unwrap(newFileAt(out ?? `${issuanceId}.pdf`));
            const { outboxPath, content } = yield* unwrap(
              exportIssuedPdf(ports.issuance)(issuanceId),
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
    { _: z.tuple([IssuanceId]), reason: Reason },
    ({ _: [issuanceId], reason }) =>
      withVault(({ ports }) =>
        outcomeOf(revoke(ports.issuance)(OPERATOR, { issuanceId, reason })),
      ),
  ),

  "audit verify": command({}, {}, () =>
    withVault(({ ports }) =>
      match(verifyLedger(ports.audit)(), {
        ok: (summary) => checked({ valid: true, ...summary }, true),
        err: (broken) => checked({ valid: false, ...broken }, false),
      }),
    ),
  ),
  "audit log": command(
    strings("limit"),
    { limit: z.coerce.number().int().min(1).default(20) },
    ({ limit }) =>
      withVault(({ ports }) => done(recentEntries(ports.audit)(limit))),
  ),

  verify: command(
    { offline: { type: "boolean" } },
    { offline: z.boolean().default(false), _: z.tuple([FilePath]) },
    ({ offline, _: [path] }) =>
      match(readBytes(path), {
        ok: (file) =>
          offline
            ? verifyOffline(offlinePorts)(file).then(judged)
            : withVault(({ ports }) =>
                verifyWithRegistry(ports.verification)(file).then(judged),
              ),
        err: failed,
      }),
  ),
};
