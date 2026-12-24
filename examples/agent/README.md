# Example agent

An agent in one file, `agent.ts`: a model on OpenRouter works the vault through the MCP server of the published `paper-vault` package, started from what `pvault connect` prints.

`pnpm example` plays a vault's life in a scratch folder and checks each step:

1. The agent deposits a phone photo of a drawn ID card, a HEIC as an iPhone takes it. The vault straightens it, and the agent certifies a copy with the only handwritten signature there is.
2. The operator adds a second signature, and adds and removes a third. Asked for another copy, the agent asks which signature to use, then uses the one it is told.
3. The agent revokes the first copy.
4. The operator revokes the agent's key. The vault refuses it from then on, another computer's key still works, and the copy the revoked key signed still verifies.

The run prints every check and exits 1 if one fails. To run it on the sources instead of the published package:

```sh
PVAULT_MAIN=apps/pvault/src/main.ts pnpm example
```

It reads `OPENROUTER_API_KEY` from `.env` at the root. The default model, `qwen/qwen4-35b-a3b`, costs about a cent a run; `OPENROUTER_MODEL` picks another.
