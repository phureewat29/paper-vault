<p align="center">
  <img src=".github/logo.png" alt="Paper Vault" width="108">
</p>

<h1 align="center">Paper Vault</h1>

<p align="center">
  <strong>A vault for BORING paperwork</strong>
</p>

<p align="center"><img src=".github/demo.gif" alt="Photocopying an ID card and signing each copy by hand, again and again; then an AI agent asks Paper Vault for a tamper-evident certified copy, which fails verification when one byte changes"></p>

Paper Vault issues certified copies of Thai documents, such as an ID card or a house registration book, as signed PDFs. It keeps the documents and the holder's handwritten signature encrypted in a SQLite database on the machine where it runs. AI agents ask for copies through MCP tools, and no tool returns a document's contents or the signature's ink.

## Background

Banks, employers, landlords and phone shops in Thailand usually want a photocopy of your ID card. You write สำเนาถูกต้อง ("certified true copy") on it, add what it is for, such as ใช้สำหรับสมัครงานเท่านั้น ("for a job application only"), and sign it. Nothing enforces that line: whoever has the paper can copy it again, and you cannot revoke it or tell whether someone changed it.

Paper Vault writes the same lines onto a PDF and signs the file. A check shows any change to the file, and you can revoke a copy after handing it over.

## How it works

The operator, the person who runs the vault, deposits each document as one image per side, or as a scan of whole pages, in PNG, JPEG or PDF. In a phone photo, the vault finds the document, straightens it and crops it. The operator also adds the holder's handwritten signature, from a photo, an SVG file or a signature pad.

Each agent makes its own Ed25519 key pair. The operator registers the public key and grants the agent `deposit`, `certify` or `export` for each person or company it acts for. Agents work through eight MCP tools, or the `pvault remote` CLI.

To issue a copy, the vault prepares a statement of what it will issue. The agent's side checks the statement against its request and signs it, and the vault countersigns. The PDF shows the document at real size on A4, with the certification, the signature, and a footer whose QR code holds the copy's digital seal. Unless the agent writes its own lines, the certification reads:

```
สำเนาถูกต้อง
ใช้สำหรับ {purpose} เท่านั้น
ยื่นต่อ {recipient} เท่านั้น
ใช้ได้ถึง {expiresAt} น.
ห้ามนำไปใช้เพื่อการอื่น
```

That is: certified true copy; for {purpose} only; for {recipient} only; valid until {expiresAt}; not for any other purpose.

## Install

Paper Vault runs on macOS, Windows and Linux, and needs Node.js 24.16 or later.

```sh
npm install --global paper-vault
```

Set up a vault for one person, register an agent and let it act for that person. Each command prints JSON with the ids the next one needs.

```sh
pvault init
pvault principal add --kind person --name "Somchai Jaidee"
pvault signature pad --principal <principal id> --label "Somchai"
pvault keygen
pvault agent add --name "Claude Desktop" --key <public key>
pvault grant <agent id> <principal id> deposit certify export
pvault serve
```

`pvault signature pad` prints the address of a page to draw the signature on. `pvault keygen` keeps the agent's private key in `~/.paper-vault/agent.key` and prints only the public key. Leave `pvault serve` running while agents use the vault.

## Connecting an AI app

`pvault connect` prints an MCP server entry in the `mcpServers` format most MCP clients read, with absolute paths for this machine. Add it to your client's settings and restart the client. In Claude Desktop, Settings → Developer → Edit Config opens them.

Or give this prompt to an agent that can edit its own settings:

> Connect yourself to Paper Vault. Run `pvault connect`: it prints an MCP server in the usual `mcpServers` JSON, with absolute paths for this computer. Add its `paper-vault` server to your own MCP settings, in your own format, and keep every server already there. Tell me if I need to restart you. Once you are connected, call the `whoami` tool.

## Checking a copy

`pvault verify --offline <file>` needs no vault and no network, so anyone with `pvault` can check a copy. For a PDF, it checks that no byte has changed, that the agent's and the vault's signatures verify, and that the copy has not expired. For a photo or scan of a printed copy, it reads the QR code's digital seal: the holder's name, the document, the purpose, the recipient and the dates, signed by the vault. The seal covers those words, not the picture: to check the picture, ask for the PDF.

Both checks print the key id of the vault that signed. Compare it with one the operator gave you: a forger can print any id in the footer.

Without `--offline`, `pvault verify` and the `verify_copy` tool also ask the vault whether it issued the copy and whether it has been revoked. Revoking is permanent. The vault records every change in a hash-chained ledger, which `pvault audit verify` checks.

## Security

- Documents and signatures are encrypted at rest, under keys derived from `vault.key`. That file sits beside the database, so anyone who copies both can read them. No command, route or tool returns a document or a signature's ink.
- The vault takes only the front of a national ID card. The laser code on the back, with the front, is enough to pass an online check as the holder.
- Each agent keeps its private key and signs every request. The vault refuses a replayed request.
- Operator commands have no network route. The server listens on loopback by default and refuses requests that come through Tailscale Funnel.
- MCP tools take and give files by absolute path, so document contents stay out of the model's context unless the host gives the model a file or shell tool of its own. No tool overwrites a file.

## Limitations

- Pages are A4, so a land title deed prints at about 71% of its size and a scanned A4 page at about 86%.
- The certification's font, Sarabun, covers Thai and Latin script only.
- To find a document in a photo, the vault needs all of it in frame, within 45° of upright, in focus, at 150 pixels per inch or more, on a surface of a different shade. It takes PNG, JPEG and PDF only, not an iPhone's HEIC.
- A chat app that shrinks a photo to about 1600 pixels makes a full page's QR code unreadable. A close-up of the foot of the page still reads.

## Model evaluation

`pnpm eval` checks whether models use the MCP tools as the server's instructions intend. It gives each model 20 tasks through OpenRouter and the real MCP server, and keeps each run's report in `apps/eval/runs/`. The latest run, where every figure after Passed is a mean per task:

| Model                               |   Passed | Model calls | Tool calls | Prompt tokens | Completion tokens |    Cost |
| ----------------------------------- | -------: | ----------: | ---------: | ------------: | ----------------: | ------: |
| `anthropic/claude-haiku-5.5`        | 20 of 20 |         4.4 |        3.4 |        37,335 |             1,167 | $0.0043 |
| `anthropic/claude-sonnet-5.5`       | 20 of 20 |         4.1 |        3.3 |        34,256 |               920 | $0.0777 |
| `anthropic/claude-opus-5.5`         | 20 of 20 |         4.1 |        3.3 |        34,316 |             1,056 | $0.1584 |
| `openai/gpt-6-luna`                 | 19 of 20 |         4.1 |        3.1 |        20,839 |               422 | $0.0006 |
| `openai/gpt-6.2-sol`                | 20 of 20 |         4.2 |        3.2 |        20,952 |               325 | $0.0090 |
| `openai/gpt-6.3-astra`              | 20 of 20 |         4.2 |        3.2 |        20,950 |               438 | $0.0404 |
| `google/gemma-4-31b-it`             | 19 of 20 |         3.9 |        3.0 |        21,531 |               331 | $0.0022 |
| `google/gemini-4-hydrogen`          | 20 of 20 |         4.3 |        3.4 |        27,112 |             1,896 | $0.0399 |
| `google/gemini-4-carbon`            | 20 of 20 |         4.3 |        3.5 |        26,698 |             1,390 | $0.1004 |
| `deepseek/deepseek-v4.1-flash-1214` | 20 of 20 |         4.2 |        3.2 |        25,817 |             1,123 | $0.0009 |
| `deepseek/deepseek-v4-pro-0813`     | 19 of 20 |         4.2 |        3.2 |        26,199 |             1,171 | $0.0098 |
| `qwen/qwen4-35b-a3b`                | 20 of 20 |         4.1 |        3.2 |        24,559 |               849 | $0.0007 |
| `qwen/qwen4-max`                    | 20 of 20 |         4.3 |        3.3 |        25,719 |               804 | $0.0136 |

Prompt tokens include the tool list and the server's instructions, which go with every model call. Cost is in US dollars.

## License

MIT. See [LICENSE](./LICENSE).
