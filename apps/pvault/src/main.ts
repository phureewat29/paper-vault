#!/usr/bin/env node
import { agentCommands } from "./agent/commands.ts";
import { runProgram } from "./program.ts";

// The Operator's commands load only to run one of theirs: an Agent's command loads neither native module, so the MCP server starts wherever Node does.
await runProgram(
  agentCommands,
  async () => (await import("./operator/commands.ts")).operatorCommands,
);
