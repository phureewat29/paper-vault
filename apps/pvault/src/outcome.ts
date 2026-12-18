import type { ParseArgsOptionsConfig } from "node:util";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { attempt } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import type { Verdict } from "@paper-vault/validators";
import { andThen, err, match, ok } from "@paper-vault/core/result";
import {
  Label,
  MAX_SIDES,
  PrincipalId,
  RevokeInput,
  SourceDocumentKind,
} from "@paper-vault/validators";

export type Outcome = {
  readonly value: unknown;
  readonly stream: "stdout" | "stderr";
  readonly exitCode: 0 | 1;
};

export const done = (value: unknown): Outcome => ({
  value,
  stream: "stdout",
  exitCode: 0,
});

export type Rejection = Readonly<Record<string, unknown>> & {
  readonly kind: string;
};

export const failed = (rejection: Rejection): Outcome => ({
  value: rejection,
  stream: "stderr",
  exitCode: 1,
});

/** A check's report goes to stdout whether it passed or not. The exit code carries the answer. */
export const checked = (report: unknown, passed: boolean): Outcome => ({
  value: report,
  stream: "stdout",
  exitCode: passed ? 0 : 1,
});

export const outcomeOf = (result: Result<unknown, Rejection>): Outcome =>
  match(result, { ok: done, err: failed });

export const judged = (verdict: Verdict): Outcome =>
  checked(verdict, verdict.valid);

export type Command = (argv: readonly string[]) => Promise<Outcome>;

export const strings = (...names: readonly string[]): ParseArgsOptionsConfig =>
  Object.fromEntries(names.map((name) => [name, { type: "string" }]));

const argsOf = (
  options: ParseArgsOptionsConfig,
  argv: readonly string[],
): Result<unknown, string> => {
  const [error, parsed] = attempt(() =>
    parseArgs({ args: [...argv], options, allowPositionals: true }),
  );
  return parsed === null
    ? err(String(error))
    : ok({ ...parsed.values, _: parsed.positionals });
};

const checkedBy = <Schema extends z.ZodType>(
  schema: Schema,
  args: unknown,
): Result<z.infer<Schema>, string> => {
  const parsed = schema.safeParse(args);
  return parsed.success ? ok(parsed.data) : err(z.prettifyError(parsed.error));
};

export const None = z.object({});
export const OfPrincipal = z.object({ principal: PrincipalId });

/** A path as given, made absolute, so that every report names a file the same way. */
export const FilePath = z.string().transform((path) => resolve(path));

/** One file a Side, in the kind's order. */
export const DepositArgs = z.object({
  principal: PrincipalId,
  kind: SourceDocumentKind,
  label: Label,
  _: z.array(FilePath).min(1).max(MAX_SIDES),
});

export const Reason = RevokeInput.shape.reason;

// Positionals arrive as `_`. Input the schema refuses is a usage failure.
export const command =
  <Schema extends z.ZodType>(
    options: ParseArgsOptionsConfig,
    schema: Schema,
    run: (args: z.infer<Schema>) => Outcome | Promise<Outcome>,
  ): Command =>
  async (argv) =>
    match(
      andThen(argsOf(options, argv), (args) => checkedBy(schema, args)),
      { ok: run, err: (message) => failed({ kind: "usage", message }) },
    );
