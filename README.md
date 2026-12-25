<p align="center">
  <img src=".github/logo.png" alt="Paper Vault" width="108">
</p>

<h1 align="center">Paper Vault</h1>

<p align="center">
  <strong>Manage your BORING paperwork</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/paper-vault"><img src="https://img.shields.io/npm/v/paper-vault.svg" alt="npm version" /></a>
  <a href="https://github.com/phureewat29/paper-vault/blob/main/LICENSE"><img src="https://img.shields.io/github/license/phureewat29/paper-vault.svg" alt="MIT license" /></a>
</p>

<p align="center">
  <img src=".github/demo.gif" alt="Someone photocopies an ID card and signs each copy by hand, again and again. Then an AI agent asks Paper Vault for a certified copy and emails it to HR. HR's own agent finds the file valid, and finds a printed copy altered because its date was changed." width="600">
  <br>
  <sub>In the film, the phone controls an agent on the computer that runs Paper Vault, and a separate mail tool sends the email.</sub>
</p>

Paper Vault issues certified copies of Thai documents, such as an ID card or a house registration book, as signed PDFs. A vault belongs to one person or company. It keeps their documents and handwritten signatures encrypted in a SQLite database on the machine where it runs. AI agents ask for copies through MCP tools, and no tool returns a document's contents or a signature's ink.

## Background

Banks, employers, landlords and phone shops in Thailand usually want a photocopy of your ID card. You write สำเนาถูกต้อง ("certified true copy") on it, add what it is for, such as ใช้สำหรับสมัครงานเท่านั้น ("for a job application only"), and sign it. Nothing enforces that line: whoever has the paper can copy it again, and you cannot revoke it or tell whether someone changed it.

Paper Vault writes the same lines onto a PDF and signs the file. Whoever gets a copy can check it with standard tools, without Paper Vault, and any change to the file shows.

## How it works

The operator, the person who runs the vault, deposits each document as one image per side, or as a scan of whole pages, in PNG, JPEG, HEIC or PDF. In a phone photo, the vault finds the document, crops it, straightens it and turns it upright, with small models that run on your machine. The operator also adds one or more handwritten signatures, from a photo, an SVG file or a signature pad.

Each agent signs its requests with a key of its own. The operator registers the public key, and that key opens the whole vault until the operator revokes it. Agents work through seven MCP tools, or the `pvault remote` CLI.

You decide which signature goes on each copy: name it when you ask, and with several to choose from the agent asks you.

To issue a copy, the vault prepares a statement of what it will issue. The agent's side checks the statement against its request and signs it, and the vault then signs the PDF. The PDF shows the document at real size on A4, with the certification, the signature, and a footer whose QR code holds the copy's digital seal. Unless the agent writes its own lines, the certification reads:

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

Then one command sets everything up:

```sh
pvault init --name "Phureewat A"
```

It creates your vault in `~/.pvault`: everything you put in it is yours, and copies print your name under the signature, so give it in full. It makes and registers an agent key for this computer, starts the vault as a login service and checks that the vault answers. It prints the key's public half, the file that holds the private half, and the MCP entry for your AI app. Run it again after you update `pvault` or Node: it keeps what is there and restarts the service.

Last, draw your signature. This command prints the address of a page to draw on:

```sh
pvault signature pad --label everyday
```

Add as many as you use, each with its own label. `pvault signature list` shows them and `pvault signature remove` removes one.

The service listens on `127.0.0.1:4780` only and starts when you log in, from launchd on macOS, systemd on Linux and the Run key on Windows. `pvault service uninstall` stops it and `pvault service install` brings it back; neither touches the vault. Uninstall the service before you remove `pvault`, and on Windows before you update it. Where there is no such service, as in a container, `pvault init` says so: keep `pvault serve` running yourself.

## Keys

`pvault init` makes the key for this computer. For another computer, or to give an agent a key you can revoke by itself, run `pvault keygen` where that agent runs, then add the public key it prints on the vault's computer:

```sh
pvault key add --name laptop --key=<public key>
pvault key list
pvault key revoke <key id>
```

Every key opens everything in the vault. A revoked key stops working at once, and the copies it asked for still verify.

A vault keeps one person's or company's documents. For another, set `PVAULT_HOME` to another folder and `PVAULT_PORT` to another port, and run `pvault init` again.

## Connecting an AI app

`pvault connect` prints an MCP server entry in the `mcpServers` format most MCP clients read, with absolute paths for this machine. Add it to your client's settings and restart the client. In Claude Desktop, Settings → Developer → Edit Config opens them.

Or give this prompt to an agent that can edit its own settings:

> Connect yourself to Paper Vault. Run `pvault connect`: it prints an MCP server in the usual `mcpServers` JSON, with absolute paths for this computer. Add its `paper-vault` server to your own MCP settings, in your own format, and keep every server already there. Tell me if I need to restart you. Once you are connected, call the `whoami` tool.

## Checking a copy

A copy carries two signatures by the vault's key (ECDSA P-256), and anyone can check them, or have an AI do it, without Paper Vault and without a network:

- **The PDF** has a standard PDF signature (PAdES) over the whole file, which `pdfsig`, pyHanko and Adobe Acrobat check. Any change to the file shows.
- **The QR code** on each page is a signed JWT (ES256) with the public key in its header. It holds the holder's name, the kind of document, the purpose, the recipient and the dates, for checking a printed copy. It covers those words, not the picture: to check the picture, ask for the PDF.

The signatures show which key signed, not whose key it is. So the holder sends the vault's key id with the copy, and the reader compares: it is the SHA-256 of the public key in either signature. A forger can print any id in the footer. When an agent certifies a copy, it gets a paragraph for the email that says all this and gives the key id.

For example, `check.py` checks the text of a QR code:

```python
import hashlib, sys
import jwt
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

text, key_id = sys.argv[1:]
key = jwt.PyJWK(jwt.get_unverified_header(text)["jwk"], algorithm="ES256").key
spki = key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
assert hashlib.sha256(spki).hexdigest() == key_id, "signed with another key"
print(jwt.decode(text, key, algorithms=["ES256"]))  # stops if it is changed or expired
```

Run it with the text any QR reader gives, and the key id you sent:

```sh
uv run --with "pyjwt[crypto]" check.py <QR code text> <key id>
```

Then compare what it prints with the words on the paper.

`pvault verify <file>` runs the same checks on a PDF or on a photo or scan of a printed copy, and also needs no vault and no network.

No check of a copy can show that it was revoked: only the vault knows. `pvault issuance list` and the agent's `list_issuances` show it by the issuance id in the footer, so tell whoever holds a copy when you revoke it. Revoking is permanent. The vault records every change in a hash-chained ledger, which `pvault audit verify` checks.

## Security

- Documents and signatures are encrypted at rest, under keys derived from `vault.key`. That file sits beside the database, so anyone who copies both can read them. No command, route or tool returns a document or a signature's ink.
- The back of a national ID card is optional. Its laser code, with the front, is enough to pass an online check as the holder, so leave it out unless the recipient asks for it.
- Each agent keeps its private key and signs every request. The vault refuses a replayed request.
- Operator commands have no network route. The server listens on loopback by default and refuses requests that come through Tailscale Funnel.
- MCP tools take and give files by absolute path, so document contents stay out of the model's context unless the host gives the model a file or shell tool of its own. No tool overwrites a file.

## Limitations

- Pages are A4, so a land title deed prints at about 68% of its size and a scanned A4 page at about 83%.
- The certification's font, Sarabun, covers Thai and Latin script only.
- To find a document in a photo, the vault needs all of it in frame, in focus, at 150 pixels per inch or more. It crops a folded or curved page by its four corners, so its edges stay bent. It takes PNG, JPEG, PDF and an iPhone's HEIC.
- A chat app that shrinks a photo below about 1600 pixels makes a full page's QR code unreadable. A close-up of the QR code still reads.
- The vault signs its own certificate, so a PDF reader shows the signer as unknown until the reader's user trusts it.

## Model evaluation

`pnpm eval` checks whether models use the MCP tools as the server's instructions intend. It gives each model a set of tasks through OpenRouter and the real MCP server, and keeps each run's report in `apps/eval/runs/`. The latest run, on 2026-12-24, had 21 tasks. In its results, every figure after Passed is a mean per task:

| Model                               |   Passed | Model calls | Tool calls | Prompt tokens | Completion tokens |    Cost |
| ----------------------------------- | -------: | ----------: | ---------: | ------------: | ----------------: | ------: |
| `anthropic/claude-haiku-5.5`        | 21 of 21 |         3.2 |        3.3 |        23,150 |             1,304 | $0.0030 |
| `anthropic/claude-sonnet-5.6`       | 21 of 21 |         3.3 |        3.4 |        23,591 |             1,122 | $0.0584 |
| `anthropic/claude-opus-5.6`         | 21 of 21 |         2.7 |        3.5 |        19,249 |             1,048 | $0.0980 |
| `openai/gpt-6-luna`                 | 20 of 21 |         4.2 |        3.4 |        17,986 |               578 | $0.0007 |
| `openai/gpt-6.2-sol`                | 21 of 21 |         3.9 |        3.5 |        16,347 |               355 | $0.0096 |
| `openai/gpt-6.3-astra`              | 21 of 21 |         4.1 |        3.5 |        17,352 |               410 | $0.0410 |
| `google/gemma-4-31b-it`             | 16 of 21 |         5.1 |        5.1 |        27,387 |               410 | $0.0027 |
| `google/gemini-4-hydrogen`          | 21 of 21 |         3.4 |        3.6 |        17,857 |             1,983 | $0.0359 |
| `google/gemini-4-carbon`            | 21 of 21 |         3.2 |        3.7 |        16,918 |             1,646 | $0.0818 |
| `deepseek/deepseek-v4.1-flash-1214` | 21 of 21 |         3.7 |        3.4 |        19,046 |             1,431 | $0.0008 |
| `deepseek/deepseek-v4-pro-0813`     | 19 of 21 |         3.4 |        3.2 |        17,866 |               981 | $0.0078 |
| `qwen/qwen4-35b-a3b`                | 20 of 21 |         3.0 |        3.5 |        15,615 |             1,076 | $0.0005 |
| `qwen/qwen4-max`                    | 21 of 21 |         3.0 |        3.4 |        15,592 |             1,059 | $0.0143 |

Five of the nine trials not passed are `gemma-4-31b-it`: in four it kept sending calls with empty file lists or missing values, and in one it mistyped the path to save at. The others: `gpt-6-luna` dropped a digit of an id, `qwen4-35b-a3b` sent a garbled purpose and corrected it, and `deepseek-v4-pro-0813` stopped halfway once and swapped a deed's two sides once. Prompt tokens include the tool list and the server's instructions, which go with every model call. Cost is in US dollars.

## License

MIT. See [LICENSE](./LICENSE).

The typewriter in the film is ["1930s style typewriter - w/o branding"](https://sketchfab.com/3d-models/1d6009449fe84fd79454c4081eb743bf) by Kuba Wójcik, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
