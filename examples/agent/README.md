# Example agent

An agent in one file, `agent.ts`: a model on OpenRouter works the vault through the MCP server of the published `paper-vault` package, started from what `pvault connect` prints.

`pnpm example` plays the full loop in a scratch folder. It sets up a vault for a made-up holder, then the agent deposits a drawn ID card, certifies a copy and checks it. Last, `pvault verify` checks the PDF offline and against the vault, and the run fails if either check does.

It reads `OPENROUTER_API_KEY` from `.env` at the root. The default model, `qwen/qwen4-35b-a3b`, costs about a cent a run; `OPENROUTER_MODEL` picks another.
