import { isAbsolute } from "node:path";
import { z } from "zod";

import type { CheckName } from "@paper-vault/validators";
import { map } from "@paper-vault/core/result";
import {
  Actor,
  AgentId,
  ByPrincipal,
  Capability,
  CertifyRequest,
  DepositInput,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  MAX_SIDES,
  OFFLINE_CHECKS,
  PrincipalId,
  PublicKey,
  Recipient,
  REGISTRY_CHECKS,
  RevokeInput,
  SEAL_CHECKS,
  SEAL_REGISTRY_CHECKS,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
  Statement,
  Status,
  Verdict,
} from "@paper-vault/validators";

import type { McpTool } from "./tool.ts";
import { DateTime } from "../date-time.ts";
import { ADDS, defineTool, READS, REVOKES } from "./tool.ts";

const AbsolutePath = z.string().refine(isAbsolute, {
  error: ({ input }) =>
    typeof input === "string" && input.startsWith("~")
      ? "Must be an absolute path: '~' is not expanded"
      : "Must be an absolute path",
});

const PRINCIPAL_ID =
  "The principal's id: prn_ and 32 hex digits, as whoami lists it under grants.";

const SourceDocument = z.object({
  id: SourceDocumentId,
  principalId: PrincipalId,
  kind: SourceDocumentKind,
  label: z.string(),
  files: z.array(
    z.object({
      side: Side,
      format: Format,
      contentHash: Hash,
      sizeBytes: z.number().int(),
      rectifiedFrom: Hash.optional(),
    }),
  ),
  contentHash: Hash,
  depositedAt: Instant,
});

const HandwrittenSignature = z.object({
  id: HandwrittenSignatureId,
  principalId: PrincipalId,
  label: z.string(),
  hash: Hash,
  capturedAt: Instant,
});

/** An Issuance as a tool reports it: one Status, and no proof, which only the PDF needs. */
const Issuance = z.object({
  id: IssuanceId,
  status: Status,
  agentId: AgentId,
  sourceDocumentId: SourceDocumentId,
  statement: Statement,
  outboxPath: z.string().optional(),
  revokedAt: Instant.optional(),
  revokedBy: Actor.optional(),
  reason: z.string().optional(),
});

/**
 * A model acts on a result's hint more readily than on a description, so a
 * Duplicate says what to do in the result itself. duplicateOf lists the
 * earliest first, and naming one default keeps every model on the same one.
 */
const duplicateHint = (
  duplicateOf: readonly string[],
): { readonly hint?: string } => {
  const [earliest] = duplicateOf;
  const earlier = duplicateOf.join(", ");
  return earliest === undefined
    ? {}
    : {
        hint: `This principal already had this document as ${earlier}. They hold the same files, so a copy from any of them is the same. Tell the user, name ${earlier} to them, and unless the user names another, certify from the earliest, ${earliest}.`,
      };
};

/** A host may turn a missing value into text. A recipient is signed into the copy, which can be revoked but never changed. */
const SPELLED_NULL = /^(?:null|undefined|none)$/i;

const RecipientMeant = Recipient.refine((text) => !SPELLED_NULL.test(text), {
  error: ({ input }) => `Pass JSON null, not the text '${String(input)}'`,
});

const outboxOnly = (outboxPath: string): string =>
  `The PDF is only in the vault's outbox, at ${outboxPath}, since no path to save it at was given. Tell the user where it is.`;

const CHECK_MEANINGS: Readonly<Record<CheckName, string>> = {
  digital_seal_found:
    "the photo or scan shows a QR code that holds a Digital seal",
  digital_seal_valid:
    "the seal's signature verifies, under this vault's key, over what this vault issued for that issuance",
  proof_well_formed: "the PDF carries a statement and proof that can be read",
  file_unmodified: "the file is byte for byte what was issued",
  attestation_valid: "the agent's attestation over the statement verifies",
  countersignature_valid: "the vault's countersignature verifies",
  issued_by_this_vault: "this vault's key countersigned it",
  signer_registered:
    "the signing agent was registered and not revoked when the copy was issued",
  recorded:
    "this vault holds the issuance the copy names, and for a PDF with this statement",
  anchored: "this vault's audit ledger holds the entry the proof points to",
  not_revoked: "the copy has not been revoked",
  not_expired: "the copy's expiry, if it has one, has not passed",
};

const inWords = (names: readonly CheckName[]): string =>
  names.map((name) => `${name} (${CHECK_MEANINGS[name]})`).join("; ");

export const TOOLS: readonly McpTool[] = [
  defineTool({
    name: "whoami",
    title: "Who am I",
    description:
      "Call this first. Returns agentId, name and keyId, which say who this agent is; agentKeyPath, the key file that signs its requests; vault, the vault it talks to, with its url, keyId and publicKey; grants, each principal it may act for, by principalId and principalName, with its capabilities (deposit, certify, export), so that the agent finds the person the user names and asks the user when no principalName or more than one fits; defaultCertification: the lines a copy carries unless overlayLines replace them, with {purpose}, {recipient} and {expiresAt} where certify_copy's purpose, recipient and expiry go. A line with {recipient} or {expiresAt} is printed only when certify_copy is given that value; the other lines are printed as they are. Their language is the language to write a purpose in; and timeZone, the IANA time zone, such as Asia/Bangkok, whose clocks the copy's dates are printed on.",
    hints: READS,
    need: "any",
    input: z.strictObject({}),
    fields: {},
    output: z.object({
      agentId: AgentId,
      name: z.string(),
      keyId: KeyId,
      agentKeyPath: z.string(),
      vault: z.object({ url: z.string(), keyId: KeyId, publicKey: PublicKey }),
      grants: z.array(
        z.object({
          principalId: PrincipalId,
          principalName: z.string(),
          capabilities: z.array(Capability),
        }),
      ),
      defaultCertification: z.array(z.string()),
      timeZone: z.string(),
    }),
    run: (agent) => agent.whoami(),
  }),
  defineTool({
    name: "list_documents",
    title: "List source documents",
    description:
      "Lists a principal's source documents, the earliest deposited first: id, principalId, kind, label, its files (side, format, contentHash, sizeBytes, and rectifiedFrom when the vault cut the side out of a photo: that photo's SHA-256), its contentHash and depositedAt, never their contents. A file's contentHash is the SHA-256 of its bytes in lower-case hex, and a source document's is the SHA-256 of its files' contentHash hex strings joined with nothing between. Never ask the user what a document says, or to paste or upload a document into the chat.",
    hints: READS,
    need: "any",
    input: ByPrincipal,
    fields: { principalId: PRINCIPAL_ID },
    output: z.object({ sourceDocuments: z.array(SourceDocument) }),
    run: async (agent, { principalId }) =>
      map(await agent.listDocuments(principalId), (sourceDocuments) => ({
        sourceDocuments,
      })),
  }),
  defineTool({
    name: "list_signatures",
    title: "List handwritten signatures",
    description:
      "Lists a principal's handwritten signatures: id, principalId, label, hash and capturedAt. Never their strokes.",
    hints: READS,
    need: "any",
    input: ByPrincipal,
    fields: { principalId: PRINCIPAL_ID },
    output: z.object({ handwrittenSignatures: z.array(HandwrittenSignature) }),
    run: async (agent, { principalId }) =>
      map(await agent.listSignatures(principalId), (handwrittenSignatures) => ({
        handwrittenSignatures,
      })),
  }),
  defineTool({
    name: "deposit_document",
    title: "Deposit a source document",
    description:
      "Deposits a principal's source document from files on this machine, named by absolute path. Needs the deposit capability. When the user gives you files to deposit, deposit them, even if list_documents shows a document of the same kind: list_documents cannot show whether they are the same files, and duplicateOf will. Skip the deposit only when the user asks for a copy of a document already in the vault, since a copy can be certified from a source document deposited before. Each deposit makes a new source document, even of files deposited before. The result gives it as sourceDocument, in the form list_documents lists, with duplicateOf and sometimes a hint. If duplicateOf is not empty, the principal already had this document, and duplicateOf lists the earlier ones, the earliest first. They hold the same files, so a copy from any of them is the same. Tell the user, name the earlier ones to them, and unless the user names another, certify from the earliest. Give one PNG or JPEG per side, as the user gives it: a phone photo of the original lying flat, a scan, or an image cropped to its edges. The vault finds the side in a photo and cuts it out flat at its real proportions; the file then has rectifiedFrom, and you tell the user to look at the copy before handing it over. Give the sides in this order. For national_id: the front only. The vault never keeps an ID card's back, whose laser code would let anyone check the card online as its holder, so never deposit it, as any kind. For driving_license and land_title_deed: front, then back. For house_registration: first page, then name page. For bank_passbook: first page. For passport: the data page. Later sides may be left out. A photo the vault cannot cut a side out of is refused as side_not_found, sideways, low_resolution or blurry, and the hint says what to ask the user; never edit an image yourself. The copy shows each side at real size. For company_certificate or other, or for a file that already shows whole sheets, give one PNG, JPEG or unencrypted PDF.",
    hints: ADDS,
    need: "deposit",
    input: DepositInput.omit({ contentsBase64: true }).extend({
      paths: z.array(AbsolutePath).min(1).max(MAX_SIDES),
    }),
    fields: {
      principalId: PRINCIPAL_ID,
      kind: "What the original is: national_id, driving_license, passport, house_registration, land_title_deed, bank_passbook, company_certificate or other. It decides the sides and their real size.",
      label:
        "A short name for the document, for example 'ID card': one line, at most 100 characters, no space at either end.",
      paths: `1 to ${String(MAX_SIDES)} absolute paths of files on this machine, one per side in order. '~' is not expanded.`,
    },
    output: z.object({
      sourceDocument: SourceDocument,
      duplicateOf: z.array(SourceDocumentId),
      hint: z.string().optional(),
    }),
    run: async (agent, input) =>
      map(
        await agent.depositFiles(input),
        ({ sourceDocument, duplicateOf }) => ({
          sourceDocument,
          duplicateOf,
          ...duplicateHint(duplicateOf),
        }),
      ),
  }),
  defineTool({
    name: "certify_copy",
    title: "Certify a copy",
    description:
      "Issues a certified copy of one source document as a signed PDF. Needs the certify capability, and export to save the PDF at outputPath. The copy carries the default certification that whoami reports, with purpose, recipient and expiresAt in their places, unless overlayLines replace it. Narrow the copy to the one use the user asks for: purpose names that use, recipient whom the copy is handed to, and expiresAt until when it may be used, as far as the user's words say; never invent a recipient or an expiry the user did not give. Write purpose in the language of that certification, translating the user's words if they are in another language, and tell the user the exact words you used. Set handwrittenSignature to 'latest' unless the user asked for no handwritten signature or for a particular one. Every field is listed as required so that strict function calling works: pass JSON null for recipient, expiresAt and overlayLines unless the user gave them. The vault always keeps the PDF in its outbox, and with outputPath this tool also saves it at that path. Before anything is issued, it refuses an outputPath whose folder is missing or takes no new files, where a file already is, or for a principal whose grant lacks export (forbidden); it never overwrites a file. The result gives issuanceId, sourceDocumentId, status, recipient, expiresAt, the statement, outboxPath (where the vault keeps the PDF) and either savedTo (the absolute path of the saved file) or, when outputPath was null, notSaved (where the PDF is). statement.overlayLines are the lines printed on the copy: the default certification with purpose filled in, or the overlayLines you gave. statement holds recipient and expiresAt only when they were set.",
    hints: ADDS,
    need: "certify",
    input: CertifyRequest.extend({
      recipient: RecipientMeant.optional(),
      expiresAt: DateTime.optional(),
      outputPath: AbsolutePath.optional(),
    }),
    fields: {
      sourceDocumentId:
        "The source document to copy: src_ and 32 hex digits, from list_documents or deposit_document.",
      purpose:
        "What the copy is for: a short phrase naming the one use, as narrowly as the user's words allow, that reads correctly as it stands in place of {purpose} in the default certification that whoami reports. Write it in that certification's language, translated from the user's words if they are in another language: for a Thai certification, 'to open a bank account' becomes เปิดบัญชีธนาคาร. One line, at most 200 characters, no space at either end. It goes into the certification and the statement exactly as given.",
      recipient:
        "Whom the copy is handed to: the bank, company, embassy, office or person the user names as receiving it, as the user names it; never the principal whose document it is. The default certification prints it in place of {recipient}, so the copy may serve only that recipient. One line, at most 200 characters. Null: the user named none, and the copy names no recipient; never guess one. The text 'null', 'undefined' or 'none' is refused: pass JSON null.",
      expiresAt:
        "When the copy stops being valid, as RFC 3339 with Z or a UTC offset; fractional seconds are allowed. The default certification prints it in place of {expiresAt} on the clocks of the timeZone that whoami reports, so write the time the user means on those clocks with that zone's offset: when the user names a last day, 23:59 of that day, so that with Asia/Bangkok, until 31 January 2027 is 2027-01-31T23:59:00+07:00. Null: the user gave no time limit, and the copy never expires.",
      overlayLines:
        "1 to 6 lines, each at most 300 characters, that replace the default certification on the copy. Null: the copy carries the default certification.",
      handwrittenSignature:
        "Required. 'latest' places the principal's newest handwritten signature, the usual choice for a Thai certified copy; if the principal has none, the call fails with no_handwritten_signature and nothing is issued. 'none' places no handwritten signature; the PDF is still signed by the agent and countersigned by the vault. Or give an hws_ id from list_signatures.",
      outputPath:
        "Absolute path of a new PDF file on this machine; '~' is not expanded. You need not check the path first: before anything is issued, the tool refuses it as folder_not_found, folder_unwritable or file_exists, or as forbidden when this agent lacks export for the principal, and it never overwrites a file. After such a refusal, ask the user in your answer for another path, or on forbidden whether the copy may stay only in the vault's outbox, and use only what the user answers: never pick a folder or file name yourself, never look at, create or change a folder or file with a shell or any tool outside paper-vault, and do not call certify_copy again until the user answers. Until then, skip any step that uses this copy, such as verify_copy, say so, and never verify or report another copy in its place. Null: the PDF stays in the vault's outbox only; pass null only if the user asks for that.",
    },
    output: z.object({
      issuanceId: IssuanceId,
      sourceDocumentId: SourceDocumentId,
      status: Status,
      /** The signed Statement leaves out what was not given; the tool says null. */
      recipient: z.string().nullable(),
      expiresAt: Instant.nullable(),
      statement: Statement,
      outboxPath: z.string(),
      savedTo: z.string().optional(),
      notSaved: z.string().optional(),
    }),
    run: async (agent, { outputPath, ...request }) =>
      map(
        await agent.certifyTo(request, outputPath),
        ({ issuance, outboxPath, savedTo }) => ({
          issuanceId: issuance.id,
          sourceDocumentId: issuance.sourceDocumentId,
          status: issuance.status,
          recipient: issuance.statement.recipient ?? null,
          expiresAt: issuance.statement.expiresAt ?? null,
          statement: issuance.statement,
          outboxPath,
          ...(savedTo === undefined
            ? { notSaved: outboxOnly(outboxPath) }
            : { savedTo }),
        }),
      ),
  }),
  defineTool({
    name: "list_issuances",
    title: "List issuances",
    description:
      "Lists a principal's issuances. Each gives id (the value certify_copy returns as issuanceId); status; agentId, the agent that issued it; sourceDocumentId; statement, which holds recipient and expiresAt only when they were set; while the vault keeps its PDF, the outboxPath where it is; and, once revoked, revokedAt, revokedBy and reason. finalized: issued. expired: issued, and its expiry has passed. revoked: withdrawn for good, and the PDF is gone from the outbox. prepared: signing did not finish, and no PDF was issued.",
    hints: READS,
    need: "any",
    input: ByPrincipal,
    fields: { principalId: PRINCIPAL_ID },
    output: z.object({ issuances: z.array(Issuance) }),
    run: async (agent, { principalId }) =>
      map(await agent.listIssuances(principalId), (issuances) => ({
        issuances,
      })),
  }),
  defineTool({
    name: "revoke_issuance",
    title: "Revoke an issuance",
    description:
      "Revokes a finalized issuance, with a reason. Permanent: verification fails for its PDF from then on. Needs the certify capability. The result gives the issuance, revoked, in the form list_issuances lists.",
    hints: REVOKES,
    need: "certify",
    input: RevokeInput,
    fields: {
      issuanceId: "The issuance to revoke: iss_ and 32 hex digits.",
      reason:
        "Why, as it will be recorded: one line, at most 500 characters, no space at either end.",
    },
    output: z.object({ issuance: Issuance }),
    run: async (agent, input) =>
      map(await agent.revoke(input), (issuance) => ({ issuance })),
  }),
  defineTool({
    name: "verify_copy",
    title: "Verify a copy",
    description: `Checks a certified copy on this machine against the vault: an issued PDF, or a photo or scan of a printed copy as PNG or JPEG, read by the Digital seal in its QR code. Call it on a copy you certify only after certify_copy has answered with its savedTo or outboxPath, never in the same batch of calls as certify_copy. Returns valid, true only when every check passes; issuanceId, the issuance the copy names, left out when nothing can be read; for a photo or scan whose Digital seal verifies, digitalSeal, what this vault issued under it: principalName, kind, purpose, recipient, issuedAt, expiresAt and vaultKeyId; and checks, a list of {name, passed}, with passed true or false. A PDF gets these checks: ${inWords([...OFFLINE_CHECKS, ...REGISTRY_CHECKS])}. A photo or scan gets these: ${inWords([...SEAL_CHECKS, ...SEAL_REGISTRY_CHECKS])}. A valid Digital seal proves that this vault issued a copy for that principal, kind of document, purpose and recipient, not that the picture on the paper is unaltered: tell the user to hold the name, document, purpose and recipient printed on the paper against digitalSeal, and to ask the sender for the PDF when the picture itself matters.`,
    hints: READS,
    need: "any",
    input: z.strictObject({ path: AbsolutePath }),
    fields: {
      path: "Absolute path, on this machine, of the PDF or of the PNG or JPEG photo or scan of a printed copy. '~' is not expanded. When the vault runs on this machine, the outboxPath that certify_copy or list_issuances gives is such a path.",
    },
    output: Verdict,
    run: (agent, { path }) => agent.verifyFile(path),
  }),
];
