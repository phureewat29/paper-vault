import assert from "node:assert/strict";
import { test } from "node:test";
import { invariant } from "es-toolkit";
import { z } from "zod";

import { err } from "@paper-vault/core/result";

import type { Rejection } from "../src/outcome.ts";
import { TOOLS } from "../src/agent/mcp/tools.ts";

/**
 * The keywords that OpenAI's strict function calling takes and DeepSeek's
 * strict mode documents. DeepSeek refuses length and item limits and
 * documents anyOf, but neither type arrays nor the null type that an
 * optional field needs here.
 */
const KEYWORDS = new Set([
  "type",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "anyOf",
  "pattern",
  "format",
]);
const TYPES = new Set([
  "object",
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "null",
]);

const Schema = z.record(z.string(), z.unknown());
const Branches = z.array(z.unknown()).default([]);
const Properties = Schema.default({});

const objectBreaches = (
  schema: z.infer<typeof Schema>,
  at: string,
): readonly string[] => [
  ...(schema.additionalProperties === false
    ? []
    : [`${at}: additionalProperties is not false`]),
  ...(JSON.stringify(schema.required) ===
  JSON.stringify(Object.keys(Properties.parse(schema.properties)))
    ? []
    : [`${at}: not every property is required`]),
];

/** Every way a schema, and each schema inside it, breaks a rule of either strict mode. */
const breachesOf = (value: unknown, at: string): readonly string[] => {
  const schema = Schema.parse(value);
  const children = [
    ...Object.entries(Properties.parse(schema.properties)).map(
      ([field, child]) => [`${at}.${field}`, child] as const,
    ),
    ...(schema.items === undefined ? [] : [[`${at}[]`, schema.items] as const]),
    ...Branches.parse(schema.anyOf).map(
      (branch, index) => [`${at}|${String(index)}`, branch] as const,
    ),
  ];
  return [
    ...Object.keys(schema)
      .filter((keyword) => !KEYWORDS.has(keyword))
      .map((keyword) => `${at}: ${keyword}`),
    ...(schema.type === undefined ||
    (typeof schema.type === "string" && TYPES.has(schema.type))
      ? []
      : [`${at}: type ${JSON.stringify(schema.type)}`]),
    ...(schema.type === "object" ? objectBreaches(schema, at) : []),
    ...children.flatMap(([path, child]) => breachesOf(child, path)),
  ];
};

test("every advertised input schema suits OpenAI's strict function calling and keeps to DeepSeek's strict keywords, null aside", () => {
  TOOLS.forEach(({ listing: { name, inputSchema } }) => {
    assert.equal(inputSchema.type, "object", name);
    assert.equal("anyOf" in inputSchema, false, name);
    assert.deepEqual(breachesOf(inputSchema, name), [], name);
  });
  assert.deepEqual(
    breachesOf(
      {
        type: "object",
        properties: {
          label: { type: ["string", "null"], maxLength: 100 },
          paths: { type: "array", minItems: 1, items: { type: "string" } },
        },
        required: ["label"],
      },
      "control",
    ),
    [
      "control: additionalProperties is not false",
      "control: not every property is required",
      "control.label: maxLength",
      'control.label: type ["string","null"]',
      "control.paths: minItems",
    ],
  );
});

const Refused = z.object({
  isError: z.literal(true),
  structuredContent: z.object({
    kind: z.string(),
    issues: z
      .array(
        z.object({
          field: z.string(),
          problem: z.string(),
          expected: z.string(),
        }),
      )
      .optional(),
  }),
});

/** Connecting fails, so a call that gets past its arguments says agent_key_not_found. */
const answerOf = async (name: string, args: Record<string, unknown>) => {
  const tool = TOOLS.find(({ listing }) => listing.name === name);
  invariant(tool !== undefined, `${name} is a tool`);
  const answer = await tool.answer(
    () => err({ kind: "agent_key_not_found", path: "/no.key" }),
    args,
  );
  return Refused.parse(answer).structuredContent;
};

const refusalOf = async (name: string, args: Record<string, unknown>) => {
  const { kind, issues = [] } = await answerOf(name, args);
  return { kind, fields: issues.map(({ field }) => field) };
};

const deposit = {
  kind: "national_id",
  label: "ID card",
  paths: ["/front.png"],
};
const certify = {
  sourceDocumentId: `src_${"0".repeat(32)}`,
  purpose: "เปิดบัญชีธนาคาร",
  recipient: null,
  expiresAt: null,
  overlayLines: null,
  handwrittenSignature: "none",
  outputPath: null,
};
const revoke = {
  issuanceId: `iss_${"0".repeat(32)}`,
  reason: "issued in error",
};

test("the limits left out of the advertised schemas still hold: the arguments are refused before anything is issued", async () => {
  const cases = [
    ["deposit_document", deposit, {}, []],
    ["deposit_document", deposit, { label: "x".repeat(101) }, ["label"]],
    [
      "deposit_document",
      deposit,
      { paths: ["/a.png", "/b.png", "/c.png"] },
      ["paths"],
    ],
    ["deposit_document", deposit, { paths: [] }, ["paths"]],
    ["certify_copy", certify, {}, []],
    ["certify_copy", certify, { purpose: "x".repeat(201) }, ["purpose"]],
    ["certify_copy", certify, { recipient: "x".repeat(201) }, ["recipient"]],
    [
      "certify_copy",
      certify,
      { overlayLines: Array.from({ length: 7 }, () => "line") },
      ["overlayLines"],
    ],
    ["certify_copy", certify, { overlayLines: [] }, ["overlayLines"]],
    [
      "certify_copy",
      certify,
      { overlayLines: ["x".repeat(301)] },
      ["overlayLines.0"],
    ],
    ["revoke_issuance", revoke, {}, []],
    ["revoke_issuance", revoke, { reason: "x".repeat(501) }, ["reason"]],
  ] as const;
  for (const [name, valid, change, fields] of cases) {
    const refusal = await refusalOf(name, { ...valid, ...change });
    assert.deepEqual(
      refusal,
      fields.length === 0
        ? { kind: "agent_key_not_found", fields: [] }
        : { kind: "invalid_input", fields },
      `${name} ${JSON.stringify(change)}`,
    );
  }
});

test("Gemini CLI's wait_for_previous is ignored, and any other unknown field is still refused", async () => {
  const cases = [
    ["whoami", {}],
    ["certify_copy", certify],
  ] as const;
  for (const [name, valid] of cases) {
    for (const waitForPrevious of [true, false]) {
      assert.deepEqual(
        await refusalOf(name, { ...valid, wait_for_previous: waitForPrevious }),
        await refusalOf(name, valid),
        `${name} wait_for_previous ${String(waitForPrevious)}`,
      );
    }
    assert.deepEqual(
      await refusalOf(name, { ...valid, wait_for_next: true }),
      { kind: "invalid_input", fields: ["wait_for_next"] },
      name,
    );
  }
});

test("an invalid_input problem describes the value that was sent", async () => {
  const problemsOf = async (name: string, args: Record<string, unknown>) =>
    ((await answerOf(name, args)).issues ?? []).map(({ field, problem }) => ({
      field,
      problem,
    }));
  assert.deepEqual(
    await problemsOf("certify_copy", { ...certify, outputPath: "copy.pdf" }),
    [{ field: "outputPath", problem: "Must be an absolute path" }],
  );
  assert.deepEqual(
    await problemsOf("certify_copy", { ...certify, outputPath: "~/copy.pdf" }),
    [
      {
        field: "outputPath",
        problem: "Must be an absolute path: '~' is not expanded",
      },
    ],
  );
  for (const choice of ["", "bogus", "hws_123"]) {
    assert.deepEqual(
      await problemsOf("certify_copy", {
        ...certify,
        handwrittenSignature: choice,
      }),
      [
        {
          field: "handwrittenSignature",
          problem: "Must be 'none' or hws_ followed by 32 hex digits",
        },
      ],
      choice,
    );
  }
  for (const label of ["ID card ", " ID card", "ID\ncard", ""]) {
    assert.deepEqual(
      await problemsOf("deposit_document", { ...deposit, label }),
      [
        {
          field: "label",
          problem:
            "Must be one line of text, with no line break and no space at either end",
        },
      ],
      JSON.stringify(label),
    );
  }
  assert.deepEqual((await answerOf("whoami", { colour: "red" })).issues, [
    {
      field: "colour",
      problem: "This tool has no such field",
      expected: "No fields: this tool takes an empty object",
    },
  ]);
});

test("a recipient spelled as null is refused, so it is never signed into a copy", async () => {
  for (const spelled of ["null", "NULL", "Undefined", "None"]) {
    const { kind, issues = [] } = await answerOf("certify_copy", {
      ...certify,
      recipient: spelled,
    });
    assert.deepEqual(
      [kind, issues.map(({ field, problem }) => ({ field, problem }))],
      [
        "invalid_input",
        [
          {
            field: "recipient",
            problem: `Pass JSON null, not the text '${spelled}'`,
          },
        ],
      ],
      spelled,
    );
  }
  for (const recipient of [null, "Nonthaburi Land Office", "Bangkok Bank"]) {
    assert.deepEqual(
      await refusalOf("certify_copy", { ...certify, recipient }),
      { kind: "agent_key_not_found", fields: [] },
      String(recipient),
    );
  }
});

test("a hint states the failure's values and who acts, and a failure without a value its words need has no hint", async () => {
  const whoami = TOOLS.find(({ listing }) => listing.name === "whoami");
  invariant(whoami !== undefined, "whoami is a tool");
  const Answered = z.object({
    structuredContent: z.object({ hint: z.string().optional() }).loose(),
  });
  /** Connecting fails with the failure given, so whoami answers with it. */
  const hintOf = async (failure: Rejection) =>
    Answered.parse(await whoami.answer(() => err(failure), {}))
      .structuredContent.hint;
  const cases: readonly (readonly [Rejection, string | undefined])[] = [
    [
      {
        kind: "handwritten_signature_not_found",
        handwrittenSignatureId: "hws_1",
      },
      "Nothing was issued: this vault holds no handwritten signature hws_1. Call list_signatures, and ask the user which of those it lists goes on the copy.",
    ],
    [
      {
        kind: "file_unwritable",
        path: "/out/copy.pdf",
        issuanceId: `iss_${"0".repeat(32)}`,
        outboxPath: "/vault/outbox/copy.pdf",
      },
      "The copy was issued, but could not be saved at /out/copy.pdf. The vault keeps it in its outbox at /vault/outbox/copy.pdf. Tell the user both paths. The agent does not certify again: that would issue a second copy.",
    ],
    [
      { kind: "encrypted_pdf", file: 0, path: "/in/locked.pdf" },
      "Nothing was deposited: the PDF /in/locked.pdf has a password. Ask the user for the PDF without one; the agent never removes a password.",
    ],
    [
      {
        kind: "low_resolution",
        file: 1,
        side: "name_page",
        dpi: 96,
        minimumDpi: 150,
        path: "/in/name.jpg",
      },
      "Nothing was deposited: the name page in /in/name.jpg holds 96 pixels per inch, and a copy needs 150. The photo should be taken closer, with the original filling most of the frame. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.",
    ],
    [
      { kind: "blurry", file: 0, side: "data_page", path: "/in/p.jpg" },
      "Nothing was deposited: the data page in /in/p.jpg is out of focus. The photo should be taken in good light, with the phone held still and focused on the original. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.",
    ],
    [
      { kind: "too_many_files", sides: [] },
      "Nothing was deposited: this kind of document takes one file, a photo, scan or PDF of the whole document. Ask the user which one file to deposit.",
    ],
    [
      { kind: "agent_key_unreadable", path: "/keys/agent.key" },
      "The file at /keys/agent.key is not a key file that `pvault keygen` wrote. Ask the user to point PVAULT_AGENT_KEY (or --agent-key of pvault remote mcp) at the right file.",
    ],
    [
      { kind: "funnel_refused" },
      "The vault refused the request because it came in through Tailscale Funnel, from the internet. Ask the user to stop Tailscale Funnel on the vault's port and to reach the vault inside their tailnet with tailscale serve.",
    ],
    [
      { kind: "too_large" },
      "The vault refused the request as too large, so nothing was deposited or issued: it takes at most 25 MB of files for one document. Ask the user for smaller files; the agent never shrinks or converts a file.",
    ],
    [
      { kind: "unknown_key" },
      "The vault does not know this agent's key. Ask the user to add it with `pvault key add` and the public key from `pvault keygen`.",
    ],
    [
      { kind: "agent_key_revoked" },
      "This agent's key was revoked. Ask the user to make another with `pvault keygen` and add it with `pvault key add`.",
    ],
    [{ kind: "folder_not_found" }, undefined],
    [{ kind: "side_not_found", side: "front" }, undefined],
  ];
  for (const [failure, hint] of cases) {
    assert.equal(await hintOf(failure), hint, JSON.stringify(failure));
  }
});
