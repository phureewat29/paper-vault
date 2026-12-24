import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { attempt, attemptAsync, sortBy, uniq } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import {
  err,
  firstBroken,
  fromNullable,
  gen,
  match,
  ok,
  unwrap,
} from "@paper-vault/core/result";

import type { Scenario, Trial } from "./model.ts";
import { env } from "../env.ts";
import { CANDIDATES } from "./candidates.ts";
import { openStage } from "./fixture.ts";
import { keepIn } from "./keep.ts";
import { SCENARIO_IDS } from "./model.ts";
import { completeWith } from "./openrouter.ts";
import { writeReport } from "./report.ts";
import { SCENARIOS } from "./scenarios.ts";
import { summaryOf, unplayed } from "./services.ts";
import { playTrial } from "./usecases.ts";

/** Every run keeps its results here, in a folder named by the day it started, unless `--out` names another. A day holds one run: the latest. */
const RUNS = fileURLToPath(new URL("../runs/", import.meta.url));

const Options = z.object({
  model: z
    .array(z.string().min(1))
    .transform(uniq)
    .default(CANDIDATES.map(({ model }) => model)),
  scenario: z
    .array(z.enum(SCENARIO_IDS))
    .transform(uniq)
    .default([...SCENARIO_IDS]),
  "max-cost": z.coerce.number().positive().default(5),
  concurrency: z.coerce.number().int().min(1).max(16).default(4),
  out: z
    .string()
    .min(1)
    .transform((path) => resolve(path))
    .optional(),
});
type Options = z.infer<typeof Options>;

const printed = (stream: "stdout" | "stderr", value: unknown) =>
  process[stream].write(`${JSON.stringify(value)}\n`);

/** Runs `work` on every item, `width` at a time, and keeps the items' order. */
const inTurn = async <Item, Done>(
  items: readonly Item[],
  width: number,
  work: (item: Item) => Promise<Done>,
): Promise<readonly Done[]> => {
  const queue = [...items.entries()];
  const worker = async (): Promise<readonly (readonly [number, Done])[]> => {
    const next = queue.shift();
    return next === undefined
      ? []
      : [[next[0], await work(next[1])] as const, ...(await worker())];
  };
  const done = (
    await Promise.all(Array.from({ length: width }, worker))
  ).flat();
  return sortBy(done, [([at]) => at]).map(([, result]) => result);
};

const evaluate = async (options: Options, apiKey: string) => {
  const startedAt = new Date().toISOString().replace(/\.\d+Z$/u, "Z");
  const final = options.out ?? join(RUNS, startedAt.slice(0, 10));
  // The run writes beside its folder and takes its place only once it ends, so a run that stops halfway leaves the day's last one whole.
  const folder = `${final}.running`;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(dirname(folder), { recursive: true });
  mkdirSync(folder);
  // Counted as each answer arrives, so a Trial that stops on an error still counts what it cost.
  const spent = { usd: 0 };
  const complete = completeWith(apiKey);
  const play = playTrial({
    stage: openStage,
    complete: async (request) => {
      const completed = await complete(request);
      spent.usd += match(completed, {
        ok: ({ usage }) => usage?.cost ?? 0,
        err: () => 0,
      });
      return completed;
    },
    clock: () => performance.now(),
    keep: keepIn(folder),
  });
  const played = async (model: string, scenario: Scenario): Promise<Trial> => {
    const [error, trial] = await attemptAsync(() => play(model, scenario));
    return trial ?? unplayed(model, scenario, "error", String(error));
  };
  const pairs = options.model.flatMap((model) =>
    options.scenario.map((id) => [model, SCENARIOS[id]] as const),
  );
  const trials = await inTurn(
    pairs,
    options.concurrency,
    async ([model, scenario]) => {
      const trial =
        spent.usd >= options["max-cost"]
          ? unplayed(model, scenario, "skipped", "The budget was spent.")
          : await played(model, scenario);
      printed("stderr", trial);
      return trial;
    },
  );
  const spentUsd = Math.round(spent.usd * 10_000) / 10_000;
  const report = { startedAt, spentUsd, summary: summaryOf(trials), trials };
  writeFileSync(
    join(folder, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    { flag: "wx" },
  );
  const pdf = await writeReport(folder, report);
  rmSync(final, { recursive: true, force: true });
  renameSync(folder, final);
  printed("stdout", {
    folder: final,
    pdf: join(final, basename(pdf)),
    ...report,
  });
};

/** Why a run did not start. */
type Refusal = {
  readonly kind: "usage" | "out_exists" | "no_api_key";
  readonly message: string;
};

const argumentsGiven = (): Result<unknown, Refusal> => {
  const [error, values] = attempt(
    () =>
      parseArgs({
        options: {
          model: { type: "string", multiple: true },
          scenario: { type: "string", multiple: true },
          "max-cost": { type: "string" },
          concurrency: { type: "string" },
          out: { type: "string" },
        },
      }).values,
  );
  return values === null
    ? err({ kind: "usage", message: String(error) })
    : ok(values);
};

const optionsOf = (values: unknown): Result<Options, Refusal> => {
  const parsed = Options.safeParse(values);
  return parsed.success
    ? ok(parsed.data)
    : err({ kind: "usage", message: z.prettifyError(parsed.error) });
};

const started = gen(function* () {
  const options = yield* unwrap(optionsOf(yield* unwrap(argumentsGiven())));
  yield* unwrap(
    firstBroken<Refusal>([
      [
        options.out !== undefined && existsSync(options.out),
        {
          kind: "out_exists",
          message: `${options.out ?? ""} exists: name a folder that does not exist yet.`,
        },
      ],
    ]),
  );
  const apiKey = yield* unwrap(
    fromNullable<string, Refusal>(env.OPENROUTER_API_KEY, {
      kind: "no_api_key",
      message:
        "Set OPENROUTER_API_KEY, in the environment or in .env at the root.",
    }),
  );
  return { options, apiKey };
});

await match(started, {
  ok: ({ options, apiKey }) => evaluate(options, apiKey),
  err: (refusal) => {
    printed("stderr", refusal);
    process.exitCode = 1;
  },
});
