#!/usr/bin/env node
import { agentCommands } from "./agent/commands.ts";
import { runProgram } from "./program.ts";

// So a crash of the packed `pvault serve` names the sources: it covers what loads from here on.
process.setSourceMapsEnabled(true);

// The Operator's commands load only to run one of theirs: an Agent's command loads neither native module, so the MCP server starts wherever Node does.
await runProgram(
  agentCommands,
  async () => (await import("./operator/commands.ts")).operatorCommands,
);
