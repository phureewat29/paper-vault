<p align="center">
  <img src=".github/logo.png" alt="Paper Vault" width="108">
</p>

<h1 align="center">Paper Vault</h1>

<p align="center">
  <strong>A vault for BORING paperwork</strong>
</p>

<p align="center"><img src=".github/demo.gif" alt="Photocopying an ID card and signing each copy by hand, again and again; then an AI agent asks Paper Vault for a tamper-evident certified copy, which fails verification when one byte changes"></p>

Paper Vault keeps a person's or a company's documents on their own machine and issues certified copies of them as signed PDFs. Your AI agent asks for a copy, and never sees what the document says.

## The problem

Opening a bank account, applying for a job, renting a flat or registering a SIM card in Thailand usually starts with a photocopy of your ID card. You write สำเนาถูกต้อง ("certified true copy") and what the copy is for, sign it by hand and hand it over. Then you do it again for the next one.

- **It is manual.** Every request needs a copier, a pen and often a scanner.
- **It is open to fraud.** A paper copy cannot be taken back. Copies left with shops and offices can be reused for other purposes.
- **A wet signature proves nothing.** Nobody can tell whether a copy was altered, who issued it, or whether you still stand behind it.

## How Paper Vault solves it

Your documents and your handwritten signature stay encrypted on your machine. When someone asks for a copy, your AI agent asks the vault, and the vault issues a certified copy that is:

- **limited to one use.** It states its purpose, and can name its recipient and an expiry date.
- **tamper-evident.** Your agent signs it and the vault countersigns it with Ed25519 keys. If one byte of the PDF changes, verification fails.
- **verifiable.** Anyone can check the PDF on its own. The vault that issued a copy can also check a photo of a printout through its QR code.
- **revocable** at any time.

## Features

- **Deposit from a phone photo.** The vault finds a Thai ID card, driving licence, passport, house registration book, bank passbook or land title deed in a photo and cuts it out flat at its real size. From a photo of a signature on paper, it keeps only the ink.
- **Certify.** One call issues an A4 PDF with each side of the document at real size, the certification written across it, your signature, and a footer with the issuance id, the vault's key id, the dates and a QR code.
- **Verify.** A PDF carries its statement and both signatures, so it can be checked offline. The vault also reports whether it issued the copy and whether the copy has been revoked or has expired. For a printed copy, the QR code holds a digital seal that only the issuing vault can check.
- **Revoke.** From then on, verification reports the copy as revoked, and the vault removes its PDF from the outbox.
- **Agents with limited rights.** You register each agent by its public key and grant it `deposit`, `certify` or `export` for one person or company. Agents work through eight MCP tools, the `pvault remote` CLI or a signed API.
- **Ledger.** Every change is appended to a hash-chained ledger, which you can verify in full.
- **Tested with real models.** An evaluation runs the MCP tools with 13 models from Anthropic, OpenAI, Google, DeepSeek and Qwen.

## Security

- Document contents and signature ink are encrypted at rest. No command, API route or MCP tool returns them: they leave the vault only inside an issued PDF.
- The vault never stores the back of an ID card. Its laser code, together with the front, would let anyone verify the card online as its holder.
- An agent's private key never leaves its machine. Every request is signed and cannot be replayed.
- Your own commands have no network route. The vault listens on loopback and refuses requests that arrive through Tailscale Funnel.
- MCP tools take and return files by absolute path and never overwrite a file. This keeps document contents out of the model's context only when the host gives the model no file-read or shell tool.

## Limitations

- Pages are A4, so a land title deed is scaled down to 74%.
- The certification supports Thai and Latin scripts only.
- The vault finds a document in a photo only when it is whole, flat and within 45° of upright. HEIC photos are not supported.
- A full-page photo that a chat app has shrunk to about 1600 pixels is too coarse to read the QR code.

## License

Paper Vault is licensed under the [MIT License](./LICENSE).
