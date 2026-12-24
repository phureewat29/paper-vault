import { isAbsolute } from "node:path";
import { z } from "zod";

import type { CheckName } from "@paper-vault/validators";
import { map } from "@paper-vault/core/result";
import {
  Actor,
  CertifyRequest,
  DepositInput,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  MAX_SIDES,
  PAPER_CHECKS,
  PDF_CHECKS,
  Recipient,
  REGISTRY_CHECKS,
  RevokeInput,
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

const SourceDocument = z.object({
  id: SourceDocumentId,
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
  label: z.string(),
  hash: Hash,
  capturedAt: Instant,
});

/** An Issuance as a tool reports it: one Status, and no Attestation, which only the vault needs. */
const Issuance = z.object({
  id: IssuanceId,
  status: Status,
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
        hint: `The vault already held this document as ${earlier}. They hold the same files, so a copy from any of them is the same. Tell the user, name ${earlier} to them, and unless the user names another, certify from the earliest, ${earliest}.`,
      };
};

const NO_SIGNATURE =
  "The vault holds no handwritten signature. Before certifying, ask the user whether to issue the copy without one (handwrittenSignature 'none') or to add one first, drawn with `pvault signature pad` or from a photo of it signed on plain paper with `pvault signature add`.";

/** The user decides which HandwrittenSignature a copy carries. One leaves nothing to decide; with none or several the model asks. */
const signatureHint = (
  signatures: readonly { readonly id: string; readonly label: string }[],
): { readonly hint?: string } => {
  const listed = signatures.map(({ id, label }) => `${label} (${id})`);
  const several = `The vault holds ${String(listed.length)} handwritten signatures: ${listed.join(", ")}. Unless the user already said which one goes on this copy, or that none does, ask the user before certifying, naming them by label. Never choose for the user.`;
  return listed.length === 1
    ? {}
    : { hint: listed.length === 0 ? NO_SIGNATURE : several };
};

/** A host may turn a missing value into text. A recipient is signed into the copy, which can be revoked but never changed. */
const SPELLED_NULL = /^(?:null|undefined|none)$/i;

const RecipientMeant = Recipient.refine((text) => !SPELLED_NULL.test(text), {
  error: ({ input }) => `Pass JSON null, not the text '${String(input)}'`,
});

const outboxOnly = (outboxPath: string): string =>
  `The PDF is only in the vault's outbox, at ${outboxPath}, since no path to save it at was given. The copy is issued: do not certify it again. Tell the user where it is.`;

/** Said with each copy and not only in the description, which models forget by the time they write the message. */
const SEND_INSTRUCTIONS =
  "In any message you write to go with this copy, include verificationInstructions in full, in the message's language, with every name and the key id unchanged. Without them its reader cannot check the copy.";

const CHECK_MEANINGS: Readonly<Record<CheckName, string>> = {
  digital_seal_found:
    "the photo or scan shows a QR code that holds a Digital seal",
  digital_seal_valid:
    "the seal's signature verifies, in a PDF under the key that signed the file",
  pdf_signature_found: "the PDF carries a vault's PDF signature",
  pdf_signature_valid:
    "the PDF signature verifies under the key in its certificate",
  file_unmodified: "no byte has changed since the vault signed the file",
  issued_by_this_vault: "this vault signed the copy",
  recorded:
    "this vault holds the issuance the copy names, and a PDF starts with the pages it issued",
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
      "Call this first. Returns principalName, the one person or company whose vault this is, who signs every copy and whose name it prints. A document they keep in it may name someone else, such as the company they direct: deposit and certify what the user gives; name and keyId, the agent key this agent signs with; agentKeyPath, that key's file; vault, the vault it talks to, with its url and keyId, the id of the key that signs its copies; defaultCertification: the lines a copy carries unless overlayLines replace them, with {purpose}, {recipient} and {expiresAt} where certify_copy's purpose, recipient and expiry go. A line with {recipient} or {expiresAt} is printed only when certify_copy is given that value; the other lines are printed as they are. Their language is the language to write a purpose in; and timeZone, the IANA time zone, such as Asia/Bangkok, whose clocks the copy's dates are printed on.",
    hints: READS,
    input: z.strictObject({}),
    fields: {},
    output: z.object({
      name: z.string(),
      keyId: KeyId,
      agentKeyPath: z.string(),
      vault: z.object({ url: z.string(), keyId: KeyId }),
      principalName: z.string(),
      defaultCertification: z.array(z.string()),
      timeZone: z.string(),
    }),
    run: (agent) => agent.whoami(),
  }),
  defineTool({
    name: "list_documents",
    title: "List source documents",
    description:
      "Lists the vault's source documents, the earliest deposited first: id, kind, label, its files (side, format, contentHash, sizeBytes, and rectifiedFrom when the vault cut the side out of a photo: that photo's SHA-256), its contentHash and depositedAt, never their contents. A file's contentHash is the SHA-256 of its bytes in lower-case hex, and a source document's is the SHA-256 of its files' contentHash hex strings joined with nothing between. Never ask the user what a document says, or to paste or upload a document into the chat.",
    hints: READS,
    input: z.strictObject({}),
    fields: {},
    output: z.object({ sourceDocuments: z.array(SourceDocument) }),
    run: async (agent) =>
      map(await agent.listSourceDocuments(), (sourceDocuments) => ({
        sourceDocuments,
      })),
  }),
  defineTool({
    name: "list_signatures",
    title: "List handwritten signatures",
    description:
      "Call this before certify_copy, unless the user wants no handwritten signature. Lists the vault's handwritten signatures, the latest first: id, label, hash and capturedAt, never their strokes; and a hint when the user has to decide which one goes on the copy.",
    hints: READS,
    input: z.strictObject({}),
    fields: {},
    output: z.object({
      handwrittenSignatures: z.array(HandwrittenSignature),
      hint: z.string().optional(),
    }),
    run: async (agent) =>
      map(await agent.listHandwrittenSignatures(), (handwrittenSignatures) => ({
        handwrittenSignatures,
        ...signatureHint(handwrittenSignatures),
      })),
  }),
  defineTool({
    name: "deposit_document",
    title: "Deposit a source document",
    description:
      "Deposits a source document from files on this machine, named by absolute path. When the user gives you files to deposit, deposit them, even if list_documents shows a document of the same kind: list_documents cannot show whether they are the same files, and duplicateOf will. Skip the deposit only when the user asks for a copy of a document already in the vault, since a copy can be certified from a source document deposited before. Each deposit makes a new source document, even of files deposited before. The result gives it as sourceDocument, in the form list_documents lists, with duplicateOf and sometimes a hint. If duplicateOf is not empty, the vault already held this document, and duplicateOf lists the earlier ones, the earliest first. They hold the same files, so a copy from any of them is the same. Tell the user, name the earlier ones to them, and unless the user names another, certify from the earliest. Give one PNG, JPEG or HEIC per side, as the user gives it, never converted: a phone photo of the original taken from any angle and any way up, a scan, or an image cropped to its edges. The vault finds the page in a photo, cuts it out flat and turns it upright; the file then has rectifiedFrom, and you tell the user to look at the copy before handing it over. Give the sides in this order. For national_id, driving_license and land_title_deed: front, then back. For house_registration: first page, then name page. For bank_passbook: first page. For passport: the data page. Later sides may be left out. A photo the vault cannot cut a side out of is refused as side_not_found, low_resolution or blurry, and the hint says what to ask the user; never edit an image yourself. The copy shows each side at real size. For company_certificate or other, or for a file that already shows whole sheets, give one PNG, JPEG, HEIC or unencrypted PDF.",
    hints: ADDS,
    input: DepositInput.omit({ contentsBase64: true }).extend({
      paths: z.array(AbsolutePath).min(1).max(MAX_SIDES),
    }),
    fields: {
      kind: `What the original is: ${SourceDocumentKind.options.slice(0, -1).join(", ")} or ${SourceDocumentKind.options.at(-1) ?? ""}. It decides the sides and their real size.`,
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
      "Issues a certified copy of one source document as a signed PDF. The copy carries the default certification that whoami reports, with purpose, recipient and expiresAt in their places, unless overlayLines replace it. Narrow the copy to the one use the user asks for: purpose names that use, recipient whom the copy is handed to, and expiresAt until when it may be used, as far as the user's words say; never invent a recipient or an expiry the user did not give. Write purpose in the language of that certification, translating the user's words if they are in another language, and tell the user the exact words you used. Decide handwrittenSignature for each copy: the one the user names, or the only one list_signatures gives; when it gives several and the user named none, ask the user first. Every field is listed as required so that strict function calling works: pass JSON null for recipient, expiresAt and overlayLines unless the user gave them. The vault always keeps the PDF in its outbox, and with outputPath this tool also saves it at that path. Before anything is issued, it refuses an outputPath whose folder is missing or takes no new files, or where a file already is; it never overwrites a file. The result gives issuanceId, sourceDocumentId, status, recipient, expiresAt, the statement, outboxPath (where the vault keeps the PDF), either savedTo (the absolute path of the saved file) or, when outputPath was null, notSaved (where the PDF is), verificationInstructions, which tell whoever gets the copy how to check it without Paper Vault, and hint, which says where to put them. statement.overlayLines are the lines printed on the copy: the default certification with purpose filled in, or the overlayLines you gave. statement holds recipient and expiresAt only when they were set.",
    hints: ADDS,
    input: CertifyRequest.extend({
      recipient: RecipientMeant.optional(),
      expiresAt: DateTime.optional(),
      outputPath: AbsolutePath.optional(),
    }),
    fields: {
      sourceDocumentId:
        "The source document to copy: src_ and 32 hex digits, from list_documents or deposit_document.",
      purpose:
        "What the copy is for: a short phrase naming the one use, as narrowly as the user's words allow, that reads correctly as it stands in place of {purpose} in the default certification that whoami reports. Write it in that certification's language, translated from the user's words if they are in another language: for a Thai certification, 'to open a bank account' becomes เปิดบัญชีธนาคาร. One line, at most 150 characters, no space at either end. It goes into the certification and the statement exactly as given.",
      recipient:
        "Whom the copy is handed to: the bank, company, embassy, office or person the user names as receiving it, as the user names it; never the vault's principal, whose document it is. The default certification prints it in place of {recipient}, so the copy may serve only that recipient. One line, at most 150 characters. Null: the user named none, and the copy names no recipient; never guess one. The text 'null', 'undefined' or 'none' is refused: pass JSON null.",
      expiresAt:
        "When the copy stops being valid, as RFC 3339 with Z or a UTC offset; fractional seconds are allowed. The default certification prints it in place of {expiresAt} on the clocks of the timeZone that whoami reports, so write the time the user means on those clocks with that zone's offset: when the user names a last day, 23:59 of that day, so that with Asia/Bangkok, until 31 January 2027 is 2027-01-31T23:59:00+07:00. Null: the user gave no time limit, and the copy never expires.",
      overlayLines:
        "1 to 6 lines, each at most 300 characters, that replace the default certification on the copy. Null: the copy carries the default certification.",
      handwrittenSignature:
        "Required. The handwritten signature that goes on this copy, by its hws_ id from list_signatures: the one the user names, or the only one there is. When there are several and the user named none, ask the user which before calling. 'none' only when the user wants none; the vault still signs the PDF.",
      outputPath:
        "Absolute path of a new PDF file on this machine; '~' is not expanded. You need not check the path first: before anything is issued, the tool refuses it as folder_not_found, folder_unwritable or file_exists, and it never overwrites a file. After such a refusal, ask the user in your answer for another path, and use only what the user answers: never pick a folder or file name yourself, never look at, create or change a folder or file with a shell or any tool outside paper-vault, and do not call certify_copy again until the user answers. Until then, skip any step that uses this copy, such as verify_copy, say so, and never verify or report another copy in its place. Null: the PDF stays in the vault's outbox only; pass null only if the user asks for that.",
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
      verificationInstructions: z.string(),
      hint: z.string(),
    }),
    run: async (agent, { outputPath, ...request }) =>
      map(
        await agent.certifyTo(request, outputPath),
        ({ issuance, outboxPath, savedTo, verificationInstructions }) => ({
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
          verificationInstructions,
          hint: SEND_INSTRUCTIONS,
        }),
      ),
  }),
  defineTool({
    name: "list_issuances",
    title: "List issuances",
    description:
      "Lists the vault's issuances, the earliest first. Each gives id (the value certify_copy returns as issuanceId); status; sourceDocumentId; statement, which names the agent key that signed it as signerKeyId and holds recipient and expiresAt only when they were set; while the vault keeps its PDF, the outboxPath where it is; and, once revoked, revokedAt, revokedBy and reason. finalized: issued. expired: issued, and its expiry has passed. revoked: withdrawn for good, and the PDF is gone from the outbox. prepared: signing did not finish, and no PDF was issued.",
    hints: READS,
    input: z.strictObject({}),
    fields: {},
    output: z.object({ issuances: z.array(Issuance) }),
    run: async (agent) =>
      map(await agent.listIssuances(), (issuances) => ({
        issuances,
      })),
  }),
  defineTool({
    name: "revoke_issuance",
    title: "Revoke an issuance",
    description:
      "Revokes a finalized issuance, with a reason. Permanent: verification fails for its PDF from then on. The result gives the issuance, revoked, in the form list_issuances lists.",
    hints: REVOKES,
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
    description: `Checks a certified copy: an issued PDF, or a photo or scan of a printed copy as PNG, JPEG or HEIC, read by the Digital seal in its QR code, a signed JWT. Call it on a copy you certify only after certify_copy has answered with its savedTo or outboxPath, never in the same batch of calls as certify_copy. Returns valid, true only when every check passes; issuanceId, the issuance the copy names; vaultKeyId, the key id of the vault whose signature on the copy verifies, absent when none does; digitalSeal, the words of the copy that the vault signed, given only when the seal verifies: principalName, kind, purpose, recipient, issuedAt and expiresAt; and checks, a list of {name, passed}. A PDF gets these checks: ${inWords([...PDF_CHECKS, ...REGISTRY_CHECKS])}. A photo or scan gets these: ${inWords([...PAPER_CHECKS, ...REGISTRY_CHECKS])}. For a photo or scan, give the user digitalSeal to compare with the paper: the seal covers those words only, so for the picture, ask for the PDF. A copy from another vault fails issued_by_this_vault: say so, give its vaultKeyId for the user to compare with a key id they trust, and say that only that vault can tell whether it was revoked.`,
    hints: READS,
    input: z.strictObject({ path: AbsolutePath }),
    fields: {
      path: "Absolute path, on this machine, of the PDF or of the PNG, JPEG or HEIC photo or scan of a printed copy. '~' is not expanded. When the vault runs on this machine, the outboxPath that certify_copy or list_issuances gives is such a path.",
    },
    output: Verdict,
    run: (agent, { path }) => agent.verifyFile(path),
  }),
];
