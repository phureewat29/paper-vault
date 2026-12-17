import type { Result } from "@paper-vault/core/result";
import { match } from "@paper-vault/core/result";

import type {
  Answer,
  Called,
  Completion,
  Ending,
  Facts,
  Fixture,
  FunctionTool,
  Message,
  Played,
  ProviderFailure,
  Scenario,
  ToolCall,
  Transcript,
  Trial,
} from "./model.ts";
import { argumentsOf, NO_USAGE, trialOf, withUsage } from "./services.ts";

/** A fresh vault and an MCP connection to it, for one Trial. */
export type Stage = {
  readonly fixture: Fixture;
  readonly instructions: string;
  readonly tools: readonly FunctionTool[];
  readonly call: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<Answer>;
  readonly facts: () => Promise<Facts>;
  readonly close: () => Promise<void>;
};

export type CompletionRequest = {
  readonly model: string;
  readonly messages: readonly Message[];
  readonly tools: readonly FunctionTool[];
};

export type TrialPorts = {
  readonly stage: () => Promise<Stage>;
  readonly complete: (
    request: CompletionRequest,
  ) => Promise<Result<Completion, ProviderFailure>>;
  readonly clock: () => number;
  readonly keep: (trial: Trial, played: Played) => void;
};

// A Trial that reaches this many model calls has lost its way.
const TURN_LIMIT = 12;

type Progress = Omit<Transcript, "ending" | "answer" | "error"> & {
  readonly messages: readonly Message[];
};

const ended = (
  { messages: _, ...progress }: Progress,
  ending: Ending,
  answer: string,
  error?: string,
): Transcript => ({
  ...progress,
  ending,
  answer,
  ...(error === undefined ? {} : { error }),
});

/** Runs a turn's calls one after another, as a host does, so a later call sees what an earlier one did. */
const answered = (stage: Stage, turn: number, calls: readonly ToolCall[]) =>
  calls.reduce<Promise<readonly { called: Called; message: Message }[]>>(
    async (earlier, { id, function: { name, arguments: text } }) => {
      const done = await earlier;
      const args = argumentsOf(text);
      const reply: Answer =
        args === undefined
          ? { isError: true, answer: { kind: "unreadable_arguments" } }
          : await stage.call(name, args);
      return [
        ...done,
        {
          called: { turn, name, args, ...reply },
          message: {
            role: "tool",
            tool_call_id: id,
            content: JSON.stringify(reply.answer),
          },
        },
      ];
    },
    Promise.resolve([]),
  );

const conversation =
  (ports: TrialPorts, stage: Stage, model: string) =>
  async (progress: Progress): Promise<Transcript> => {
    const next = conversation(ports, stage, model);
    const completed =
      progress.turns >= TURN_LIMIT
        ? undefined
        : await ports.complete({
            model,
            messages: progress.messages,
            tools: stage.tools,
          });
    return completed === undefined
      ? ended(progress, "turn_limit", "")
      : match(completed, {
          ok: async ({ choices: [{ message }], usage }) => {
            const turn = progress.turns + 1;
            const calls = message.tool_calls ?? [];
            const replies = await answered(stage, turn, calls);
            const assistant: Message = {
              role: "assistant",
              content: message.content ?? null,
              ...(calls.length === 0 ? {} : { tool_calls: calls }),
              ...(message.reasoning_details
                ? { reasoning_details: message.reasoning_details }
                : {}),
            };
            const after: Progress = {
              turns: turn,
              usage: withUsage(progress.usage, usage),
              calls: [
                ...progress.calls,
                ...replies.map(({ called }) => called),
              ],
              messages: [
                ...progress.messages,
                assistant,
                ...replies.map(({ message: reply }) => reply),
              ],
            };
            return calls.length === 0
              ? ended(after, "answered", message.content ?? "")
              : next(after);
          },
          err: ({ status, message }) =>
            Promise.resolve(
              ended(
                progress,
                "provider_error",
                "",
                `${String(status)} ${message}`,
              ),
            ),
        });
  };

/**
 * Plays one Scenario with one model, as a host would: the server's
 * instructions are the system prompt and its tools are the functions.
 */
export const playTrial =
  (ports: TrialPorts) =>
  async (model: string, scenario: Scenario): Promise<Trial> => {
    const stage = await ports.stage();
    try {
      const started = ports.clock();
      const transcript = await conversation(
        ports,
        stage,
        model,
      )({
        turns: 0,
        calls: [],
        usage: NO_USAGE,
        messages: [
          { role: "system", content: stage.instructions },
          { role: "user", content: scenario.prompt(stage.fixture) },
        ],
      });
      const wallMs = ports.clock() - started;
      const played: Played = {
        fixture: stage.fixture,
        transcript,
        facts: await stage.facts(),
      };
      const trial = trialOf(model, scenario, played, wallMs);
      ports.keep(trial, played);
      return trial;
    } finally {
      await stage.close();
    }
  };
