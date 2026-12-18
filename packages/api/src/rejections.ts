import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { TRPC_ERROR_CODES_BY_KEY } from "@trpc/server/rpc";
import { z, ZodError } from "zod";

import type { Result } from "@paper-vault/core/result";
import { match } from "@paper-vault/core/result";

// A use case whose failure kind is missing here does not compile into a router.
const CODES = {
  unsigned_request: "UNAUTHORIZED",
  unknown_key: "UNAUTHORIZED",
  agent_revoked: "UNAUTHORIZED",
  stale_request: "UNAUTHORIZED",
  signature_invalid: "UNAUTHORIZED",
  nonce_reused: "UNAUTHORIZED",
  forbidden: "FORBIDDEN",
  funnel_refused: "FORBIDDEN",
  not_the_preparing_agent: "FORBIDDEN",
  principal_not_found: "NOT_FOUND",
  source_document_not_found: "NOT_FOUND",
  handwritten_signature_not_found: "NOT_FOUND",
  issuance_not_found: "NOT_FOUND",
  no_handwritten_signature: "PRECONDITION_FAILED",
  not_prepared: "PRECONDITION_FAILED",
  not_finalized: "PRECONDITION_FAILED",
  ceremony_window_passed: "PRECONDITION_FAILED",
  body_changed: "CONFLICT",
  attestation_invalid: "BAD_REQUEST",
  too_many_overlay_lines: "BAD_REQUEST",
  overlay_line_too_long: "BAD_REQUEST",
  expiry_not_in_future: "BAD_REQUEST",
  too_large: "PAYLOAD_TOO_LARGE",
  too_many_files: "BAD_REQUEST",
  unsupported_format: "UNSUPPORTED_MEDIA_TYPE",
  encrypted_pdf: "UNSUPPORTED_MEDIA_TYPE",
  side_not_found: "UNPROCESSABLE_CONTENT",
  sideways: "UNPROCESSABLE_CONTENT",
  low_resolution: "UNPROCESSABLE_CONTENT",
  blurry: "UNPROCESSABLE_CONTENT",
} as const satisfies Record<string, TRPCError["code"]>;

type Rejection = { readonly kind: keyof typeof CODES };

class Rejected extends Error {
  readonly rejection: Rejection;

  constructor(rejection: Rejection) {
    super(rejection.kind);
    this.rejection = rejection;
  }
}

const rejected = (rejection: Rejection): TRPCError =>
  new TRPCError({
    code: CODES[rejection.kind],
    message: rejection.kind,
    cause: new Rejected(rejection),
  });

/** Where a Result leaves the vault: tRPC answers a failure only when it is thrown. */
export const valueOf = <T>(result: Result<T, Rejection>): T =>
  match(result, {
    ok: (value) => value,
    err: (rejection) => {
      throw rejected(rejection);
    },
  });

type Told = { readonly kind: string; readonly message?: string };

/** A refusal from before the router runs, in the shape the router gives any rejection, so a client reads it the same way. */
export const refusalOf = (
  rejection: Rejection & { readonly message?: string },
): Response => {
  const code = CODES[rejection.kind];
  const httpStatus = getHTTPStatusCodeFromError(new TRPCError({ code }));
  return Response.json(
    {
      error: {
        message: rejection.kind,
        code: TRPC_ERROR_CODES_BY_KEY[code],
        data: { code, httpStatus, rejection },
      },
    },
    { status: httpStatus },
  );
};

const invalidInput = (cause: unknown): Told | undefined =>
  cause instanceof ZodError
    ? { kind: "invalid_input", message: z.prettifyError(cause) }
    : undefined;

/** What a client gets as `data.rejection`, to turn the error back into a value. */
export const rejectionOf = (cause: unknown): Told | undefined =>
  cause instanceof Rejected ? cause.rejection : invalidInput(cause);
