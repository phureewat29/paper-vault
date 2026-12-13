import { z } from "zod";

export const IssuanceId = z
  .string()
  .regex(/^iss_[0-9a-f]{32}$/)
  .brand<"IssuanceId">();
export type IssuanceId = z.infer<typeof IssuanceId>;

export const PrincipalId = z
  .string()
  .regex(/^prn_[0-9a-f]{32}$/)
  .brand<"PrincipalId">();
export type PrincipalId = z.infer<typeof PrincipalId>;

export const SourceDocumentId = z
  .string()
  .regex(/^src_[0-9a-f]{32}$/)
  .brand<"SourceDocumentId">();
export type SourceDocumentId = z.infer<typeof SourceDocumentId>;

/** Its pattern aborts, so that HandwrittenSignatureChoice reports its own message for a value that fits none of its forms. */
export const HandwrittenSignatureId = z
  .string()
  .regex(/^hws_[0-9a-f]{32}$/, { abort: true })
  .brand<"HandwrittenSignatureId">();
export type HandwrittenSignatureId = z.infer<typeof HandwrittenSignatureId>;

export const AgentId = z
  .string()
  .regex(/^agt_[0-9a-f]{32}$/)
  .brand<"AgentId">();
export type AgentId = z.infer<typeof AgentId>;

export const ByPrincipal = z.strictObject({ principalId: PrincipalId });
export const ByIssuance = z.strictObject({ issuanceId: IssuanceId });
