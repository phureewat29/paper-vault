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

Banks, employers, landlords and phone shops in Thailand usually want a photocopy of your ID card. You write สำเนาถูกต้อง ("certified true copy") on it, add a line saying what it is for, such as ใช้สำหรับสมัครงานเท่านั้น ("for a job application only"), and sign it. The purpose line is meant to stop anyone using the copy for something else, but nothing enforces it. Whoever has the paper can copy it again, and you have no way to revoke it or to tell later whether someone changed it.

Paper Vault writes the same lines onto a PDF and signs the file. A check of the file shows any change to it, and you can revoke a copy after handing it over.

## How it works

The operator, the person who runs the vault, deposits each document as one image per side, in a fixed order for each kind, or as one scan of whole pages. Files may be PNG, JPEG or PDF. An agent granted `deposit` can deposit too. In a phone photo of an ID card, driving licence, passport, house registration book, bank passbook or land title deed, the vault finds the document, corrects the perspective and crops it to the original's proportions.

Only the operator adds a handwritten signature: from a photo of it signed on paper, from an SVG file of pen paths, or drawn on a local signature pad. The vault stores it as vector paths.

The operator registers each agent by its Ed25519 public key and grants it any of `deposit`, `certify` and `export` for each person or company it may act for. Agents use eight MCP tools: `whoami`, `list_documents`, `list_signatures`, `deposit_document`, `certify_copy`, `list_issuances`, `revoke_issuance` and `verify_copy`. The `pvault remote` CLI and the TypeScript SDK offer the same operations.

When an agent calls `certify_copy`, the vault prepares a statement describing the copy. The SDK on the agent's machine compares the statement with the request and signs it with the agent's key only if they match. That signature is the attestation. The vault then countersigns.

The PDF shows each side of the document at real size on A4, with the certification lines, the handwritten signature, and the holder's name and the date written across it. A footer gives the issuance id, the vault's key id, the issue and expiry times, and a QR code that holds the copy's digital seal. The vault saves every PDF to its outbox folder. An agent with `export` gets the file; any other agent gets its path.

An agent may write up to six certification lines of its own. Otherwise the vault uses its default certification, a template that `pvault init` sets to the usual Thai wording:

```
สำเนาถูกต้อง
ใช้สำหรับ {purpose} เท่านั้น
ยื่นต่อ {recipient} เท่านั้น
ใช้ได้ถึง {expiresAt} น.
ห้ามนำไปใช้เพื่อการอื่น
```

In English: certified true copy; for {purpose} only; for submission to {recipient} only; valid until {expiresAt}; not to be used for any other purpose. The vault leaves out the recipient line when the request names no recipient, and the expiry line when it sets no expiry.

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

`pvault connect` prints an MCP server entry in the `mcpServers` format that most MCP clients read, with absolute paths for this machine. Add its `paper-vault` entry to the client's settings and restart the client. In Claude Desktop, Settings → Developer → Edit Config opens that file.

An agent that can run commands and edit its own settings can do this itself, given this prompt:

> Connect yourself to Paper Vault. Run `pvault connect`: it prints an MCP server in the usual `mcpServers` JSON, with absolute paths for this computer. Add its `paper-vault` server to your own MCP settings, in your own format, and keep every server already there. Tell me if I need to restart you. Once you are connected, call the `whoami` tool.

## Checking a copy

`pvault verify --offline` needs no vault, no key of its own and no network connection, so anyone who has `pvault` can check a copy from any vault. Given a PDF, it checks that the embedded statement and proof are well formed, that no byte has changed since the copy was issued, that the agent's attestation and the vault's countersignature verify, and that the copy has not expired.

Given a photo or scan of a printed copy, it reads the QR code instead. The code holds a digital seal: the issuance id, the holder's name, the kind of document, the purpose, the recipient, and the issue and expiry times, with the vault's Ed25519 signature over them and the vault's public key. The check verifies the signature and the expiry, and prints the seal's words for the reader to hold against the page. The seal covers only those words. Anyone who needs to know that the picture of the document is unaltered should ask for the PDF.

Both checks print the key id of the vault whose signature verifies. A valid signature shows only which key signed, so whoever checks should compare that key id with one they got from the vault's operator. The key id printed in the footer is no evidence, because a forger can print any id there.

`pvault verify` without `--offline`, and the `verify_copy` tool, also ask the vault whether it issued the copy, whether it has been revoked, and, for a PDF, whether the agent was registered when it signed. A copy from another vault passes the offline checks and fails these. Only the vault that issued a copy can say whether it was revoked.

Revoking a copy is permanent. The vault records the reason and deletes the PDF from its outbox, and from then on every check through the vault reports the copy as revoked. The vault appends every state change, such as a deposit, a grant or a revocation, to a hash-chained ledger, and `pvault audit verify` checks the whole chain.

## Security

- Document files and signature ink are encrypted at rest, each under its own key derived from the vault's master key. The master key is in `vault.key` beside the database, so anyone who copies both files can read them. No command, route or MCP tool returns the files or the ink; they appear only inside issued PDFs.
- The vault takes only the front of a national ID card and refuses a second file. The laser code on the back, with the front, is enough to pass an online check of the card as its holder. The `deposit_document` tool also tells agents never to deposit the back under another kind.
- An agent generates its key pair itself and gives the operator only the public key. The agent signs every request, and the vault rejects a replayed one.
- Operator commands run locally and have no network route. The server listens on loopback by default and rejects requests that come in through Tailscale Funnel.
- MCP tools take and return files by absolute path, so document contents stay out of the model's context as long as the host gives the model no file-read or shell tool of its own. No tool overwrites an existing file.

## Limitations

- Pages are A4, so the vault copies a land title deed at about 71% of its real size and a scanned A4 page at about 86%.
- The certification is set in Sarabun, which covers Thai and Latin script only.
- The vault finds a document in a photo only when the whole of it is in frame, within 45° of upright, and stands out against the surface under it. The photo must be in focus and hold at least 150 pixels per inch of the document. The vault takes only PNG, JPEG and PDF, so it refuses an iPhone's HEIC photo.
- A chat app that shrinks a photo to about 1600 pixels on its long side leaves the QR code of a full page too coarse to read. A close-up of the foot of the page reads even at that size.

## Model evaluation

`pnpm eval` checks whether models use the MCP tools as the server's instructions intend. It gives 20 tasks to each of 13 models from Anthropic, OpenAI, Google, DeepSeek and Alibaba (Qwen), through OpenRouter and the real MCP server, and keeps each run's report in `apps/eval/runs/`. In the run of 18 December 2026, 245 of 260 trials passed.

## License

MIT. See [LICENSE](./LICENSE).
