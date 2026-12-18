#!/usr/bin/env node
import { agentCommands } from "./agent/commands.ts";
import { runProgram } from "./program.ts";

const named = (name: string) => Object.hasOwn(agentCommands, name);
const [first = "", second = ""] = process.argv.slice(2);

// An Agent's command loads none of the Operator's code, and so neither native module: the MCP server starts wherever Node does.
await runProgram(
  named(`${first} ${second}`) || named(first)
    ? agentCommands
    : {
        ...(await import("./operator/commands.ts")).operatorCommands,
        ...agentCommands,
      },
);
