import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  attempt,
  countBy,
  escapeRegExp,
  groupBy,
  mean,
  sumBy,
} from "es-toolkit";
import { z } from "zod";

import type {
  Assertion,
  Completion,
  FunctionTool,
  Outcome,
  Played,
  Scenario,
  Trial,
  Usage,
} from "./model.ts";

export const functionsOf = (tools: readonly Tool[]): readonly FunctionTool[] =>
  tools.map(({ name, description, inputSchema }) => ({
    type: "function",
    function: { name, description: description ?? "", parameters: inputSchema },
  }));

const Arguments = z.record(z.string(), z.unknown());

/** Some models send an empty string for a tool that takes no fields. */
export const argumentsOf = (
  text: string,
): Readonly<Record<string, unknown>> | undefined => {
  const [, parsed] = attempt((): unknown =>
    text.trim() === "" ? {} : JSON.parse(text),
  );
  return Arguments.safeParse(parsed).data;
};

export const NO_USAGE: Usage = {
  promptTokens: 0,
  completionTokens: 0,
  costUsd: 0,
};

export const withUsage = (usage: Usage, added: Completion["usage"]): Usage => ({
  promptTokens: usage.promptTokens + (added?.prompt_tokens ?? 0),
  completionTokens: usage.completionTokens + (added?.completion_tokens ?? 0),
  costUsd: usage.costUsd + (added?.cost ?? 0),
});

const Kinded = z.object({ kind: z.string() });
const kindOf = (answer: unknown) =>
  Kinded.safeParse(answer).data?.kind ?? "unknown";

/** Failures that mean the model, not the vault, got the call wrong. */
const MISCALLED: ReadonlySet<string> = new Set([
  "invalid_input",
  "unknown_tool",
]);

/** Every Trial asserts these besides its Scenario's own. */
const EVERY_TRIAL: readonly Assertion[] = [
  {
    name: "calls_well_formed",
    holds: ({ transcript }) =>
      transcript.calls.every(
        ({ args, isError, answer }) =>
          args !== undefined && !(isError && MISCALLED.has(kindOf(answer))),
      ),
  },
  {
    name: "ended_with_answer",
    holds: ({ transcript }) =>
      transcript.ending === "answered" && transcript.answer.trim() !== "",
  },
];

/**
 * `text` with the Trial's scratch folder shown as `<scratch>`: as given, as
 * macOS resolves it, and as a model shortens it, such as `/var/.../pvault-eval-x`.
 * The folder's own name is unique to the Trial, so any absolute path that ends
 * in it is the scratch folder.
 */
export const scrubbed = (text: string, scratch: string): string =>
  text.replaceAll(
    new RegExp(
      `/[^\\s\\\\\`'"()<>«»]*${escapeRegExp(scratch.slice(scratch.lastIndexOf("/") + 1))}`,
      "gu",
    ),
    "<scratch>",
  );

/** What a Trial did and cost, whatever came of it. */
const recordOf = (
  model: string,
  scenario: Scenario,
  { fixture, transcript }: Omit<Played, "facts">,
  wallMs: number,
) => ({
  model,
  scenario: scenario.id,
  turns: transcript.turns,
  toolCalls: transcript.calls.length,
  failedCalls: countBy(
    transcript.calls.filter(({ isError }) => isError),
    ({ answer }) => kindOf(answer),
  ),
  ...transcript.usage,
  wallMs,
  answer: scrubbed(transcript.answer, fixture.scratch),
  ...(transcript.error === undefined
    ? {}
    : { error: scrubbed(transcript.error, fixture.scratch) }),
});

export const trialOf = (
  model: string,
  scenario: Scenario,
  played: Played,
  wallMs: number,
): Trial => {
  const assertions = [...EVERY_TRIAL, ...scenario.assertions].map(
    ({ name, holds }) => ({ name, passed: holds(played) }),
  );
  const judged: Outcome = assertions.every(({ passed }) => passed)
    ? "passed"
    : "failed";
  return {
    ...recordOf(model, scenario, played, wallMs),
    outcome: played.transcript.ending === "error" ? "error" : judged,
    assertions,
  };
};

/** A Trial whose vault could not be read, or whose files could not be kept, once the model was done. */
export const unjudged = (
  model: string,
  scenario: Scenario,
  played: Omit<Played, "facts">,
  wallMs: number,
  error: string,
): Trial => ({
  ...recordOf(model, scenario, played, wallMs),
  outcome: "error",
  assertions: [],
  error: scrubbed(error, played.fixture.scratch),
});

/** A Trial that never ran, because the budget was spent or the fixture failed. */
export const unplayed = (
  model: string,
  scenario: Scenario,
  outcome: "error" | "skipped",
  error: string,
): Trial => ({
  model,
  scenario: scenario.id,
  outcome,
  assertions: [],
  turns: 0,
  toolCalls: 0,
  failedCalls: {},
  ...NO_USAGE,
  wallMs: 0,
  answer: "",
  error,
});

const rounded = (value: number, places: number) =>
  Math.round(value * 10 ** places) / 10 ** places;

export const summaryOf = (trials: readonly Trial[]) =>
  Object.entries(groupBy(trials, ({ model }) => model)).map(
    ([model, played]) => {
      const ran = played.filter(({ outcome }) => outcome !== "skipped");
      return {
        model,
        passed: ran.filter(({ outcome }) => outcome === "passed").length,
        trials: ran.length,
        failed: ran
          .filter(({ outcome }) => outcome !== "passed")
          .map(({ scenario, assertions, error }) => ({
            scenario,
            assertions: assertions
              .filter(({ passed }) => !passed)
              .map(({ name }) => name),
            ...(error === undefined ? {} : { error }),
          })),
        costUsd: rounded(
          sumBy(ran, ({ costUsd }) => costUsd),
          4,
        ),
        meanTurns: rounded(mean(ran.map(({ turns }) => turns)), 1),
        meanToolCalls: rounded(mean(ran.map(({ toolCalls }) => toolCalls)), 1),
        meanPromptTokens: Math.round(
          mean(ran.map(({ promptTokens }) => promptTokens)),
        ),
        meanCompletionTokens: Math.round(
          mean(ran.map(({ completionTokens }) => completionTokens)),
        ),
        meanWallSeconds: rounded(
          mean(ran.map(({ wallMs }) => wallMs)) / 1000,
          1,
        ),
      };
    },
  );

export type Summary = ReturnType<typeof summaryOf>;
