import { attemptAsync } from "es-toolkit";

import type { Command, Outcome } from "./outcome.ts";
import { failed } from "./outcome.ts";

/** A command's name is its first two words when those name one, and its first word otherwise. */
const outcomeOf = async (
  commands: ReadonlyMap<string, Command>,
  args: readonly string[],
): Promise<Outcome> => {
  const [first = "", second = ""] = args;
  const paired = commands.get(`${first} ${second}`);
  const unknownCommand: Command = () =>
    Promise.resolve(
      failed({ kind: "unknown_command", commands: [...commands.keys()] }),
    );
  const found = paired ?? commands.get(first) ?? unknownCommand;
  const [error, outcome] = await attemptAsync(() =>
    found(args.slice(paired === undefined ? 1 : 2)),
  );
  return outcome ?? failed({ kind: "unexpected", message: String(error) });
};

/** Runs the command the process was started with and prints its answer as one line of JSON. */
export const runProgram = async (
  commands: Readonly<Record<string, Command>>,
): Promise<void> => {
  const { value, stream, exitCode } = await outcomeOf(
    new Map(Object.entries(commands)),
    process.argv.slice(2),
  );
  if (value !== undefined) process[stream].write(`${JSON.stringify(value)}\n`);
  process.exitCode = exitCode;
};
