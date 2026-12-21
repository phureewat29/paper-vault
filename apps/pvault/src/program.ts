import { attemptAsync } from "es-toolkit";

import type { Command, Outcome } from "./outcome.ts";
import { failed } from "./outcome.ts";

type Commands = Readonly<Record<string, Command>>;

/** The command `args` name, by their first two words when those name one and by the first word otherwise, and the words after its name. */
const namedIn = (
  commands: ReadonlyMap<string, Command>,
  args: readonly string[],
) => {
  const words = commands.has(args.slice(0, 2).join(" ")) ? 2 : 1;
  const command = commands.get(args.slice(0, words).join(" "));
  return command === undefined
    ? undefined
    : { command, rest: args.slice(words) };
};

const run = async (
  commands: ReadonlyMap<string, Command>,
  args: readonly string[],
): Promise<Outcome> => {
  const named = namedIn(commands, args);
  const [error, outcome] = await attemptAsync(() =>
    named === undefined
      ? Promise.resolve(
          failed({ kind: "unknown_command", commands: [...commands.keys()] }),
        )
      : named.command(named.rest),
  );
  return outcome ?? failed({ kind: "unexpected", message: String(error) });
};

/**
 * Runs the command the process was started with and prints its answer as
 * one line of JSON. `others` loads the rest of the commands, only when
 * `commands` has no command of that name.
 */
export const runProgram = async (
  commands: Commands,
  others: () => Promise<Commands>,
): Promise<void> => {
  const args = process.argv.slice(2);
  const first = new Map(Object.entries(commands));
  const { value, stream, exitCode } = await run(
    namedIn(first, args) === undefined
      ? new Map([...Object.entries(await others()), ...first])
      : first,
    args,
  );
  if (value !== undefined) process[stream].write(`${JSON.stringify(value)}\n`);
  process.exitCode = exitCode;
};
