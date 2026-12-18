import { z } from "zod";

import { match } from "@paper-vault/core/result";
import {
  HandwrittenSignatureChoice,
  IssuanceId,
  OverlayLine,
  Purpose,
  Recipient,
  SourceDocumentId,
} from "@paper-vault/validators";

import type { Command, Outcome } from "../outcome.ts";
import type { AgentOperations } from "./operations.ts";
import { env } from "../../env.ts";
import {
  command,
  DepositArgs,
  done,
  failed,
  FilePath,
  judged,
  None,
  OfPrincipal,
  outcomeOf,
  Reason,
  strings,
} from "../outcome.ts";
import { mcpServerConfiguration } from "./connect.ts";
import { DateTime } from "./date-time.ts";
import { createAgentKey } from "./key.ts";
import { serveMcp } from "./mcp/server.ts";
import { connectAgent } from "./operations.ts";

const asAgent = async (
  run: (agent: AgentOperations) => Promise<Outcome>,
): Promise<Outcome> =>
  match(
    connectAgent({ url: env.PVAULT_URL, agentKeyPath: env.PVAULT_AGENT_KEY }),
    {
      ok: run,
      err: failed,
    },
  );

export const agentCommands: Readonly<Record<string, Command>> = {
  keygen: command(
    strings("out"),
    z.object({ out: z.string().default(env.PVAULT_AGENT_KEY) }),
    ({ out }) => outcomeOf(createAgentKey(out)),
  ),
  connect: command({}, None, () =>
    done(
      mcpServerConfiguration({
        url: env.PVAULT_URL,
        agentKeyPath: env.PVAULT_AGENT_KEY,
        path: env.PATH,
        execPath: process.execPath,
        script: process.argv[1] ?? "",
      }),
    ),
  ),

  "remote whoami": command({}, None, () =>
    asAgent(async (agent) => outcomeOf(await agent.whoami())),
  ),
  "remote documents": command(
    strings("principal"),
    OfPrincipal,
    ({ principal }) =>
      asAgent(async (agent) =>
        outcomeOf(await agent.listSourceDocuments(principal)),
      ),
  ),
  "remote signatures": command(
    strings("principal"),
    OfPrincipal,
    ({ principal }) =>
      asAgent(async (agent) =>
        outcomeOf(await agent.listHandwrittenSignatures(principal)),
      ),
  ),
  "remote deposit": command(
    strings("principal", "kind", "label"),
    DepositArgs,
    ({ principal, kind, label, _: paths }) =>
      asAgent(async (agent) =>
        outcomeOf(
          await agent.depositFiles({
            principalId: principal,
            kind,
            label,
            paths,
          }),
        ),
      ),
  ),
  "remote certify": command(
    {
      ...strings(
        "document",
        "purpose",
        "recipient",
        "expires",
        "signature",
        "out",
      ),
      line: { type: "string", multiple: true },
    },
    z.object({
      document: SourceDocumentId,
      purpose: Purpose,
      recipient: Recipient.optional(),
      expires: DateTime.optional(),
      line: z.array(OverlayLine).optional(),
      signature: HandwrittenSignatureChoice.optional(),
      out: z.string().optional(),
    }),
    ({ document, purpose, recipient, expires, line, signature, out }) =>
      asAgent(async (agent) =>
        outcomeOf(
          await agent.certifyTo(
            {
              sourceDocumentId: document,
              purpose,
              recipient,
              expiresAt: expires,
              overlayLines: line,
              handwrittenSignature: signature,
            },
            out,
          ),
        ),
      ),
  ),
  "remote issuances": command(
    strings("principal"),
    OfPrincipal,
    ({ principal }) =>
      asAgent(async (agent) => outcomeOf(await agent.listIssuances(principal))),
  ),
  "remote revoke": command(
    strings("reason"),
    z.object({ _: z.tuple([IssuanceId]), reason: Reason }),
    ({ _: [issuanceId], reason }) =>
      asAgent(async (agent) =>
        outcomeOf(await agent.revoke({ issuanceId, reason })),
      ),
  ),
  "remote download": command(
    strings("out"),
    z.object({ _: z.tuple([IssuanceId]), out: z.string().optional() }),
    ({ _: [issuanceId], out }) =>
      asAgent(async (agent) =>
        outcomeOf(
          await agent.downloadTo(issuanceId, out ?? `${issuanceId}.pdf`),
        ),
      ),
  ),
  "remote verify": command(
    {},
    z.object({ _: z.tuple([FilePath]) }),
    ({ _: [path] }) =>
      asAgent(async (agent) =>
        match(await agent.verifyFile(path), { ok: judged, err: failed }),
      ),
  ),
  "remote mcp": command(
    strings("url", "agent-key"),
    z.object({
      url: z.url().optional(),
      "agent-key": z.string().min(1).optional(),
    }),
    ({ url, "agent-key": agentKeyPath }) => {
      serveMcp({
        url: url ?? env.PVAULT_URL,
        agentKeyPath: agentKeyPath ?? env.PVAULT_AGENT_KEY,
      });
      return done(undefined);
    },
  ),
};
