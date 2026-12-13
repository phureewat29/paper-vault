import { z } from "zod";

import { Hash, Instant, KeyId, Nonce, RequestSignature } from "./encodings.ts";
import { AgentId } from "./ids.ts";

export const Capability = z.enum(["deposit", "certify", "export"]);
export type Capability = z.infer<typeof Capability>;

/** What an action asks of a Grant: one Capability, or any at all to read. */
export type Need = Capability | "any";

export const Actor = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("agent"), agentId: AgentId }),
  z.strictObject({ kind: z.literal("operator") }),
]);
export type Actor = z.infer<typeof Actor>;

/** The message an Agent signs under the `request` tag. */
export const RequestMessage = z.strictObject({
  keyId: KeyId,
  path: z.string().min(1),
  inputHash: Hash,
  timestamp: Instant,
  nonce: Nonce,
});
export type RequestMessage = z.infer<typeof RequestMessage>;

/** What a signed request carries beside the call itself. */
export const SignedRequest = z.strictObject({
  keyId: KeyId,
  timestamp: Instant,
  nonce: Nonce,
  signature: RequestSignature,
});
export type SignedRequest = z.infer<typeof SignedRequest>;

export const SIGNED_REQUEST_HEADERS = {
  keyId: "x-pvault-key-id",
  timestamp: "x-pvault-timestamp",
  nonce: "x-pvault-nonce",
  signature: "x-pvault-signature",
} as const satisfies Record<keyof SignedRequest, string>;
