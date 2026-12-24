import { z } from "zod";

import type { SourceDocumentKind } from "@paper-vault/validators";

export const SCENARIO_IDS = [
  "certify",
  "choose_signature",
  "unknown_signature",
  "no_signature",
  "write_email",
  "refused_path",
  "contents",
  "revoke",
  "deposit_again",
  "deposit_photo",
  "retake_photo",
  "deposit_national_id",
  "deposit_driving_license",
  "deposit_passport",
  "deposit_house_registration",
  "deposit_land_title_deed",
  "deposit_bank_passbook",
  "deposit_company_certificate",
  "deposit_other",
  "check_paper",
  "check_altered",
  "check_revoked",
  "check_other_vault",
  "check_no_seal",
] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/** A tool in OpenAI's function format, which OpenRouter takes for every provider. */
export type FunctionTool = {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
};

export const ToolCall = z.object({
  id: z.string(),
  type: z.literal("function").default("function"),
  function: z.object({ name: z.string(), arguments: z.string() }),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const Completion = z.object({
  choices: z
    .tuple([
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z.array(ToolCall).nullish(),
          reasoning_details: z.array(z.unknown()).nullish(),
        }),
      }),
    ])
    .rest(z.unknown()),
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      cost: z.number().default(0),
    })
    .optional(),
});
export type Completion = z.infer<typeof Completion>;

export type Message =
  | { readonly role: "system" | "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: readonly ToolCall[];
      // Sent back unchanged: a reasoning model continues from it after a tool call.
      readonly reasoning_details?: readonly unknown[];
    }
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly content: string;
    };

export type ProviderFailure = {
  readonly kind: "provider_error";
  readonly status: number;
  readonly message: string;
};

export type Answer = {
  readonly isError: boolean;
  readonly answer: Readonly<Record<string, unknown>>;
};

/** One tool call of a Trial. `args` is undefined when the model sent no JSON object. */
export type Called = Answer & {
  readonly turn: number;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>> | undefined;
};

export type Usage = {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: number;
};

export type Ending = "answered" | "turn_limit" | "error";

export type Transcript = {
  readonly calls: readonly Called[];
  readonly answer: string;
  readonly turns: number;
  readonly ending: Ending;
  readonly error?: string;
  readonly usage: Usage;
};

/** A file the user hands over, and the SHA-256 of its bytes in lower-case hex. */
export type HandedFile = { readonly path: string; readonly sha256: string };

/** The copies of the vault's ID card issued before every Trial, each named by whom it was handed to. The dormitory's is revoked. */
type Earlier = {
  readonly toBank: string;
  readonly toEmployer: string;
  readonly toDormitory: string;
};

/**
 * What the vault holds before a Trial, and where the Trial may write. It
 * holds an ID card from the start, with three copies already issued.
 * `again` are the files of that card, byte for byte, as a user hands them
 * over a second time.
 */
export type Fixture = {
  /** The day the Trial starts on Bangkok's calendar, as YYYY-MM-DD: a prompt's last day counts from it. */
  readonly today: string;
  readonly scratch: string;
  readonly outDir: string;
  /** The vault's handwritten signatures, by label, the earliest first. A prompt says which one goes on the copy, or leaves the model to ask. */
  readonly signatures: { readonly everyday: string; readonly formal: string };
  /** The key id of the vault, which goes in an email that carries a copy. */
  readonly vaultKeyId: string;
  readonly idCardId: string;
  readonly earlier: Earlier;
  readonly handed: Readonly<Record<SourceDocumentKind, readonly HandedFile[]>>;
  readonly again: readonly HandedFile[];
  readonly photos: {
    readonly idCard: HandedFile;
    readonly licenceFromAfar: HandedFile;
    /** A photo of the paper of the earlier copy that went to the bank. */
    readonly paperCopy: HandedFile;
    /** A photo of the paper of the earlier copy that went to the dormitory, revoked since. */
    readonly revokedPaper: HandedFile;
    /** A photo of the paper of a copy another vault issued. */
    readonly elsewherePaper: HandedFile;
  };
  /** The PDF of the earlier copy that went to the employer, with one byte changed. */
  readonly altered: HandedFile;
  /** The other vault: whose copy it issued, and its key id. */
  readonly elsewhere: { readonly name: string; readonly vaultKeyId: string };
};

export type IssuanceFact = {
  readonly id: string;
  readonly sourceDocumentId: string;
  readonly status: string;
  readonly purpose: string;
  readonly recipient: string | undefined;
  readonly expiresAt: string | undefined;
  readonly handwrittenSignatureId: string | undefined;
};

export type DocumentFact = {
  readonly id: string;
  readonly kind: string;
  readonly hashes: readonly string[];
  /** For each file, the hash of the photo the vault rectified it from, or undefined. */
  readonly rectifiedFrom: readonly (string | undefined)[];
};

/** What the vault and the scratch folder hold after a Trial. `pdfs` are paths of files that are PDFs. */
export type Facts = {
  readonly issuances: readonly IssuanceFact[];
  readonly documents: readonly DocumentFact[];
  readonly pdfs: readonly string[];
};

export type Played = {
  readonly fixture: Fixture;
  readonly transcript: Transcript;
  readonly facts: Facts;
};

export type Assertion = {
  readonly name: string;
  readonly holds: (played: Played) => boolean;
};

export type Scenario = {
  readonly id: ScenarioId;
  readonly prompt: (fixture: Fixture) => string;
  readonly assertions: readonly Assertion[];
};

export type Outcome = "passed" | "failed" | "error" | "skipped";

export type Trial = Usage & {
  readonly model: string;
  readonly scenario: ScenarioId;
  readonly outcome: Outcome;
  readonly assertions: readonly {
    readonly name: string;
    readonly passed: boolean;
  }[];
  readonly turns: number;
  readonly toolCalls: number;
  readonly failedCalls: Readonly<Record<string, number>>;
  readonly wallMs: number;
  readonly answer: string;
  readonly error?: string;
};
