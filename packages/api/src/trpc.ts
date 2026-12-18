import { initTRPC } from "@trpc/server";

import type { AccessPorts } from "@paper-vault/core/access";
import type { CustodyPorts } from "@paper-vault/core/custody";
import type { IssuancePorts } from "@paper-vault/core/issuance";
import type { Result } from "@paper-vault/core/result";
import type { RegistryPorts } from "@paper-vault/core/verification";
import type { Actor } from "@paper-vault/validators";
import { authenticate } from "@paper-vault/core/access";
import { andThenAsync, err, ok } from "@paper-vault/core/result";
import { SIGNED_REQUEST_HEADERS, SignedRequest } from "@paper-vault/validators";

import { rejectionOf, valueOf } from "./rejections.ts";

/** The applied ports of each context, as the composition root builds them. */
export type Ports = {
  readonly access: AccessPorts;
  readonly custody: CustodyPorts;
  readonly issuance: IssuancePorts;
  readonly verification: RegistryPorts;
};

/** What each procedure gets: the request's headers and the vault's ports. */
type Context = { readonly headers: Headers; readonly ports: Ports };

const t = initTRPC.context<Context>().create({
  errorFormatter: ({ shape, error }) => ({
    ...shape,
    data: { ...shape.data, rejection: rejectionOf(error.cause) },
  }),
});

export const router = t.router;

const signedIn = (
  headers: Headers,
): Result<SignedRequest, { readonly kind: "unsigned_request" }> => {
  const signed = SignedRequest.safeParse({
    keyId: headers.get(SIGNED_REQUEST_HEADERS.keyId),
    timestamp: headers.get(SIGNED_REQUEST_HEADERS.timestamp),
    nonce: headers.get(SIGNED_REQUEST_HEADERS.nonce),
    signature: headers.get(SIGNED_REQUEST_HEADERS.signature),
  });
  return signed.success ? ok(signed.data) : err({ kind: "unsigned_request" });
};

/**
 * The only kind of procedure: nothing is reachable without a signed
 * request. It authenticates the Agent and no more. Each use case asks
 * Access whether the Agent holds the Capability it needs, once it knows
 * which Principal the call is about.
 */
export const agentProcedure = t.procedure.use(
  async ({ ctx, path, getRawInput, next }) => {
    const { headers, ports } = ctx;
    const agent = valueOf(
      await andThenAsync(signedIn(headers), async (signed) =>
        authenticate(ports.access)({
          signed,
          path,
          input: await getRawInput(),
        }),
      ),
    );
    const actor: Actor = { kind: "agent", agentId: agent.id };
    return next({ ctx: { agent, actor } });
  },
);
