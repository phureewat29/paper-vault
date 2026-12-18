import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import { escapeRegExp, invariant, omit, pickBy } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import type { Need } from "@paper-vault/validators";
import { err, genAsync, match, ok, unwrap } from "@paper-vault/core/result";
import { MAX_SOURCE_DOCUMENT_BYTES, Side } from "@paper-vault/validators";

import type { Rejection } from "../../outcome.ts";
import type { AgentOperations } from "../operations.ts";

type JsonSchema = z.core.JSONSchema.JSONSchema;

// All four stated: a host assumes the worst of a hint left out.
type Hints = {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
};

export const READS: Hints = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const ADDS: Hints = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

export const REVOKES: Hints = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

type ToolSpec<Input extends z.ZodObject, Output extends z.ZodObject> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly hints: Hints;
  /** Named in a `forbidden` failure's hint. */
  readonly need: Need;
  /** Parses the arguments. It stays the authority: the advertised schema only describes it. */
  readonly input: Input;
  /** Limits included: the advertised schema leaves them out. */
  readonly fields: { readonly [Field in keyof z.input<Input>]-?: string };
  /** What a success holds. Parsing with it drops any field it does not name. */
  readonly output: Output;
  readonly run: (
    agent: AgentOperations,
    input: z.output<Input>,
  ) => Promise<Result<DeepReadonly<z.input<Output>>, Rejection>>;
};

export type McpTool = {
  readonly listing: Tool;
  readonly answer: (
    connect: () => Result<AgentOperations, Rejection>,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<CallToolResult>;
};

const ANCHORED = /^\^(.*)\$$/;

const alternativeOf = (branch: JsonSchema): string | undefined => {
  const literal =
    typeof branch.const === "string" ? escapeRegExp(branch.const) : undefined;
  return branch.type === "string"
    ? (literal ?? ANCHORED.exec(branch.pattern ?? "")?.[1])
    : undefined;
};

// Strict function calling refuses a string `const`.
const asOnePattern = (schema: JsonSchema): JsonSchema => {
  const alternatives = (schema.anyOf ?? []).map(alternativeOf);
  const collapses =
    alternatives.length > 0 && alternatives.every((it) => it !== undefined);
  return collapses
    ? {
        ...omit(schema, ["anyOf"]),
        type: "string",
        pattern: `^(${alternatives.join("|")})$`,
      }
    : schema;
};

// DeepSeek's strict mode refuses these. The field descriptions state the
// limits, and the parse enforces them.
const LIMITS = ["minLength", "maxLength", "minItems", "maxItems"] as const;

const withoutLimits = (schema: JsonSchema): JsonSchema => ({
  ...omit(schema, LIMITS),
  ...(typeof schema.items === "object" && !Array.isArray(schema.items)
    ? { items: withoutLimits(schema.items) }
    : {}),
});

// OpenAI's strict mode takes null as a branch of anyOf. DeepSeek's documents
// anyOf, but neither type arrays nor null.
const asNullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: "null" }],
});

type Advertised = {
  readonly schema: Tool["inputSchema"];
  readonly nullable: ReadonlySet<string>;
};

// A listing carries plain JSON; zod's JSON Schema type is wider.
const JsonProperties = z.record(z.string(), z.json());

/**
 * In the shape strict function calling takes: every field required, an
 * optional one nullable. A field with a default stays non-null, so a strict
 * model has to choose; leaving it out still takes the default.
 */
const advertisedInput = (
  input: z.ZodObject,
  fields: Readonly<Record<string, string>>,
): Advertised => {
  const derived = z.toJSONSchema(input, { io: "input" });
  const required = new Set(derived.required);
  const properties = Object.entries(derived.properties ?? {}).map(
    ([field, property]) => {
      invariant(typeof property === "object", "A field has a schema");
      const optional = !required.has(field) && property.default === undefined;
      const plain = withoutLimits(
        asOnePattern(omit(property, ["default", "description"])),
      );
      return {
        field,
        optional,
        schema: {
          description: fields[field],
          ...(optional ? asNullable(plain) : plain),
        },
      };
    },
  );
  return {
    schema: {
      type: "object",
      properties: JsonProperties.parse(
        Object.fromEntries(
          properties.map(({ field, schema }) => [field, schema]),
        ),
      ),
      required: properties.map(({ field }) => field),
      additionalProperties: false,
    },
    nullable: new Set(
      properties.filter(({ optional }) => optional).map(({ field }) => field),
    ),
  };
};

const FAILURE: JsonSchema = {
  type: "object",
  description:
    "A failure: isError is true, and kind names what went wrong in lower snake_case.",
  properties: { kind: { type: "string" }, hint: { type: "string" } },
  required: ["kind"],
};

// A host that checks a failure against the output schema finds it allowed.
const advertisedOutput = (output: z.ZodObject): Tool["outputSchema"] => ({
  type: "object",
  anyOf: [omit(z.toJSONSchema(output, { io: "output" }), ["$schema"]), FAILURE],
});

type Issue = {
  readonly field: string;
  readonly problem: string;
  readonly expected: string;
};

const issuesOf = (
  error: z.ZodError,
  fields: Readonly<Record<string, string>>,
): readonly Issue[] =>
  error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => ({
          field: key,
          problem: "This tool has no such field",
          expected:
            Object.keys(fields).length === 0
              ? "No fields: this tool takes an empty object"
              : `Only these fields: ${Object.keys(fields).join(", ")}`,
        }))
      : [
          {
            field: issue.path.join("."),
            problem: issue.message,
            expected:
              fields[String(issue.path[0])] ??
              "An object with this tool's fields",
          },
        ],
  );

const parsedBy = <Input extends z.ZodObject>(
  input: Input,
  args: Readonly<Record<string, unknown>>,
  fields: Readonly<Record<string, string>>,
): Result<z.output<Input>, Rejection> => {
  const parsed = input.safeParse(args);
  return parsed.success
    ? ok(parsed.data)
    : err({ kind: "invalid_input", issues: issuesOf(parsed.error, fields) });
};

const answeredBy = <Output extends z.ZodObject>(
  output: Output,
  value: unknown,
): Result<Readonly<Record<string, unknown>>, Rejection> => {
  const parsed = output.safeParse(value);
  return parsed.success
    ? ok(parsed.data)
    : err({ kind: "unexpected", message: z.prettifyError(parsed.error) });
};

// Gemini CLI adds it to every tool's arguments (`addWaitForPreviousParameter`,
// 0.69). No tool here takes it.
const HOST_SCHEDULING_FIELD = "wait_for_previous";

// Null in a nullable field means absent: the server, not the host, decides
// what absent means. Unknown fields go on to the strict parse.
const meant = (
  args: Readonly<Record<string, unknown>>,
  nullable: ReadonlySet<string>,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(args).filter(
      ([field, value]) =>
        field !== HOST_SCHEDULING_FIELD &&
        (value !== null || !nullable.has(field)),
    ),
  );

// Words a model can pass to the user as they stand (F13).
type Hint = (failure: Rejection) => string | undefined;

// A missing value gives no hint, never the word 'undefined'.
const stating =
  <Values extends z.ZodObject>(
    values: Values,
    words: (failure: z.output<Values>) => string,
  ): Hint =>
  (failure) => {
    const parsed = values.safeParse(failure);
    return parsed.success ? words(parsed.data) : undefined;
  };

const AtPath = z.object({ path: z.string() });

const OfSourceDocument = z.object({ sourceDocumentId: z.string() });

const SIDE_IN_WORDS: Readonly<Record<Side, string>> = {
  front: "front",
  back: "back",
  data_page: "data page",
  first_page: "first page",
  name_page: "name page",
  scan: "scan",
};

const sidesInWords = (sides: readonly Side[]): string =>
  sides.map((side) => `the ${SIDE_IN_WORDS[side]}`).join(", then ");

/** The advice for any photo the vault cannot rectify, after what went wrong with this one. */
const retake = (what: string): string =>
  `Nothing was deposited: ${what}. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.`;

const OfPhoto = z.object({ side: Side, path: z.string() });

// A small model verified an older copy in place of one a refused save never
// made.
const UNMADE_COPY =
  "A step that uses this copy, such as verifying or sending it, depends on that answer: the agent skips it for now, says so, and never verifies or reports another copy in its place.";

/**
 * Each clause answers a small model's mistake: a bare "stop here" dropped
 * the user's other steps, "ask" alone asked nothing, and "never creates a
 * folder" read as leave to list or create one with a shell. Rules name the
 * agent, so a hint passed on does not tell the user what not to do.
 */
const refusedSave = (why: string, question: string, never: string): string =>
  `Nothing was issued: ${why}. The agent's answer asks the user: ${question} ${UNMADE_COPY} The agent never ${never} with a shell or any tool outside paper-vault. It uses only a path the user gives, never picks a folder or file name itself, and does not call certify_copy again until the user answers. It passes outputPath null only if the user asks for the copy to stay only in the vault.`;

// F14. It gives the question to ask: told only the choices, a small model
// put one to the Operator.
const exportRefused = stating(
  z.object({
    need: z.literal("export"),
    principalId: z.string(),
    path: z.string(),
  }),
  ({ principalId, path }) =>
    `Nothing was issued: this agent does not hold the export capability for ${principalId}, so it cannot save the copy at ${path}. The agent's answer asks the user: should the copy be issued to stay only in the vault's outbox, or will you have the operator grant export with \`pvault grant\` first? ${UNMADE_COPY} The agent calls certify_copy again, with outputPath null, only if the user chooses the outbox.`,
);

const ASK_FOR_GRANT =
  "The agent's answer asks the user to have the operator grant it with `pvault grant`.";

const grantLacking = stating(
  z.object({ need: z.literal("any"), principalId: z.string() }),
  ({ principalId }) =>
    `This agent has no grant for ${principalId}. The agent's answer asks the user to have the operator grant one with \`pvault grant\`.`,
);

const depositRefused = stating(
  z.object({ need: z.literal("deposit"), principalId: z.string() }),
  ({ principalId }) =>
    `Nothing was deposited: this agent does not hold the deposit capability for ${principalId}. ${ASK_FOR_GRANT}`,
);

const certifyRefused = stating(
  z.object({ need: z.literal("certify"), sourceDocumentId: z.string() }),
  ({ sourceDocumentId }) =>
    `Nothing was issued: this agent does not hold the certify capability for the principal of ${sourceDocumentId}. ${ASK_FOR_GRANT}`,
);

const revokeRefused = stating(
  z.object({ need: z.literal("certify"), issuanceId: z.string() }),
  ({ issuanceId }) =>
    `Nothing was revoked: this agent does not hold the certify capability for the principal of ${issuanceId}. ${ASK_FOR_GRANT}`,
);

const HINTS: Readonly<Partial<Record<string, Hint>>> = {
  request_failed: stating(
    z.object({ url: z.string() }),
    ({ url }) =>
      `Nothing answered at ${url}, so the vault is not running there. Ask the user to start it with \`pvault serve\` on its machine, or to point PVAULT_URL (or --url of pvault remote mcp) at where it listens.`,
  ),
  agent_key_not_found: stating(
    AtPath,
    ({ path }) =>
      `No key file at ${path}. Ask the user to make one with \`pvault keygen\` and have the operator add it with \`pvault agent add\`, or to point PVAULT_AGENT_KEY (or --agent-key of pvault remote mcp) at the key file.`,
  ),
  agent_key_unreadable: stating(
    AtPath,
    ({ path }) =>
      `The file at ${path} is not a key file that \`pvault keygen\` wrote. Ask the user to point PVAULT_AGENT_KEY (or --agent-key of pvault remote mcp) at the right file.`,
  ),
  funnel_refused: () =>
    "The vault refused the request because it came in through Tailscale Funnel, from the internet. Ask the user to stop Tailscale Funnel on the vault's port and to reach the vault inside their tailnet with tailscale serve.",
  too_large: () =>
    `The vault refused the request as too large, so nothing was deposited or issued: it takes at most ${String(MAX_SOURCE_DOCUMENT_BYTES / 1024 / 1024)} MB of files for one document. Ask the user for smaller files; the agent never shrinks or converts a file.`,
  unknown_key: () =>
    "The vault does not know this agent's key. Ask the operator to add it with `pvault agent add` and the public key from `pvault keygen`.",
  agent_revoked: () =>
    "The operator revoked this agent. Ask the operator to add a new agent key with `pvault agent add`.",
  forbidden: (failure) =>
    exportRefused(failure) ??
    grantLacking(failure) ??
    depositRefused(failure) ??
    certifyRefused(failure) ??
    revokeRefused(failure),
  folder_not_found: stating(AtPath, ({ path }) =>
    refusedSave(
      `the folder ${path} does not exist`,
      "which path, in a folder that exists, should the copy be saved at?",
      `looks at, creates or changes ${path} or any other folder`,
    ),
  ),
  folder_unwritable: stating(AtPath, ({ path }) =>
    refusedSave(
      `Paper Vault may not write new files in the folder ${path}`,
      "which path, in a folder that takes new files, should the copy be saved at?",
      `looks at, or changes the permissions of, ${path} or any other folder`,
    ),
  ),
  file_exists: stating(AtPath, ({ path }) =>
    refusedSave(
      `a file is already at ${path}, and Paper Vault never overwrites one`,
      "which new file name should the copy be saved as?",
      `looks at, moves, renames or deletes ${path} or any other file`,
    ),
  ),
  file_unwritable: stating(
    z.object({ path: z.string(), outboxPath: z.string() }),
    ({ path, outboxPath }) =>
      `The copy was issued, but could not be saved at ${path}. The vault keeps it in its outbox at ${outboxPath}. Tell the user both paths. The agent does not certify again: that would issue a second copy.`,
  ),
  file_unreadable: stating(
    AtPath,
    ({ path }) =>
      `No file can be read at ${path}. Ask the user for the absolute path of the file on this machine.`,
  ),
  unsupported_format: stating(
    AtPath,
    ({ path }) =>
      `Nothing was deposited: the file ${path} is not a readable PNG, JPEG or PDF, or it is a PDF given with other files. Ask the user for one PNG or JPEG photo or scan per side, or for one unencrypted PDF on its own; an iPhone saves JPEG with Settings, Camera, Formats, Most Compatible. The agent never converts a file.`,
  ),
  encrypted_pdf: stating(
    AtPath,
    ({ path }) =>
      `Nothing was deposited: the PDF ${path} has a password. Ask the user for the PDF without one; the agent never removes a password.`,
  ),
  too_many_files: stating(z.object({ sides: z.array(Side) }), ({ sides }) =>
    sides.length === 0
      ? "Nothing was deposited: this kind of document takes one file, a photo, scan or PDF of the whole document. Ask the user which one file to deposit."
      : `Nothing was deposited: this kind of document takes one file per side, at most ${String(sides.length)}: ${sidesInWords(sides)}. Deposit again with only those files, in that order; if the user's words do not say which file shows which side, ask the user.`,
  ),
  side_not_found: stating(
    OfPhoto.extend({ widthMm: z.number(), heightMm: z.number() }),
    ({ side, path, widthMm, heightMm }) =>
      retake(
        `the vault found no ${SIDE_IN_WORDS[side]} of ${String(widthMm)} × ${String(heightMm)} mm in ${path}. It looks for the original whole, flat and on its own, so the photo should show all four corners on a plain surface darker or lighter than the original, with nothing over it and no glare`,
      ),
  ),
  sideways: stating(OfPhoto, ({ side, path }) =>
    retake(
      `the ${SIDE_IN_WORDS[side]} in ${path} lies on its side, and the vault cannot tell which way up it goes. The photo should show the original upright`,
    ),
  ),
  low_resolution: stating(
    OfPhoto.extend({ dpi: z.number(), minimumDpi: z.number() }),
    ({ side, path, dpi, minimumDpi }) =>
      retake(
        `the ${SIDE_IN_WORDS[side]} in ${path} holds ${String(dpi)} pixels per inch, and a copy needs ${String(minimumDpi)}. The photo should be taken closer, with the original filling most of the frame`,
      ),
  ),
  blurry: stating(OfPhoto, ({ side, path }) =>
    retake(
      `the ${SIDE_IN_WORDS[side]} in ${path} is out of focus. The photo should be taken in good light, with the phone held still and focused on the original`,
    ),
  ),
  no_handwritten_signature: stating(
    OfSourceDocument,
    ({ sourceDocumentId }) =>
      `Nothing was issued: the principal of ${sourceDocumentId} has no handwritten signature to place. Tell the user, and ask whether to issue the copy without a handwritten signature (handwrittenSignature 'none') or to have the operator add one first, from a photo of it signed on plain paper with \`pvault signature add\`, or drawn with \`pvault signature pad\`.`,
  ),
  expiry_not_in_future: stating(
    z.object({ expiresAt: z.string(), now: z.string() }),
    ({ expiresAt, now }) =>
      `Nothing was issued: the expiry ${expiresAt} is not after the vault's time now, ${now}. Ask the user for a later time, or whether the copy may never expire (expiresAt JSON null).`,
  ),
  source_document_not_found: stating(
    OfSourceDocument,
    ({ sourceDocumentId }) =>
      `Nothing was issued: this vault holds no source document ${sourceDocumentId}. Call list_documents for the principal and certify from an id it lists, or ask the user which document they mean.`,
  ),
};

const NAMED_IDS: ReadonlySet<string> = new Set([
  "principalId",
  "sourceDocumentId",
  "issuanceId",
]);

// The vault's failures name only their kind: a hint takes its values from
// the call (F15).
const FROM_THE_CALL: Readonly<
  Partial<Record<string, (need: Need) => { readonly need?: Need }>>
> = {
  forbidden: (need) => ({ need }),
  no_handwritten_signature: () => ({}),
};

// A failure that names more than its kind, as the Agent's side's do, keeps
// its values.
const asCalled = (
  failure: Rejection,
  need: Need,
  input: Readonly<Record<string, unknown>>,
): Rejection => {
  const taken = FROM_THE_CALL[failure.kind];
  return taken === undefined || Object.keys(failure).length > 1
    ? failure
    : {
        ...failure,
        ...taken(need),
        ...pickBy(input, (_, field) => NAMED_IDS.has(field)),
      };
};

// The hint comes right after kind: Gemini CLI shows a failure after an echo
// of the arguments, and a hint near the start is less likely to be missed.
const explained = (failure: Rejection): Rejection => {
  const hint = HINTS[failure.kind]?.(failure);
  return hint === undefined
    ? failure
    : { kind: failure.kind, hint, ...omit(failure, ["kind"]) };
};

export const said = (
  value: Readonly<Record<string, unknown>>,
  isError: boolean,
): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
  isError,
});

export const defineTool = <
  Input extends z.ZodObject,
  Output extends z.ZodObject,
>(
  spec: ToolSpec<Input, Output>,
): McpTool => {
  const { schema, nullable } = advertisedInput(spec.input, spec.fields);
  return {
    listing: {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: schema,
      outputSchema: advertisedOutput(spec.output),
      annotations: { title: spec.title, ...spec.hints },
    },
    answer: async (connect, args) =>
      match(
        await genAsync(async function* () {
          const input = yield* unwrap(
            parsedBy(spec.input, meant(args, nullable), spec.fields),
          );
          const agent = yield* unwrap(connect());
          const value = yield* unwrap(
            match(await spec.run(agent, input), {
              ok,
              err: (failure) => err(asCalled(failure, spec.need, input)),
            }),
          );
          return yield* unwrap(answeredBy(spec.output, value));
        }),
        {
          ok: (value) => said(value, false),
          err: (failure) => said(explained(failure), true),
        },
      ),
  };
};
