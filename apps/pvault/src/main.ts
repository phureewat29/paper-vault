#!/usr/bin/env node
import { agentCommands } from "./agent/commands.ts";
import { operatorCommands } from "./operator/commands.ts";
import { runProgram } from "./program.ts";

await runProgram({ ...operatorCommands, ...agentCommands });
