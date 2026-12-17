<p align="center">
  <img src=".github/logo.png" alt="Paper Vault" width="108">
</p>

<h1 align="center">Paper Vault</h1>

<p align="center">
  <strong>A vault for BORING paperwork</strong>
</p>

<p align="center"><img src=".github/demo.gif" alt="Photocopying, signing and sending an ID card again and again; then an AI agent asks Paper Vault for a certified copy, signed twice and hashed, which fails its check when one byte changes"></p>

A local-first vault that lets AI agents issue certified true copies of a person's or a company's documents as signed PDFs. The documents and the handwritten signature stay encrypted on the owner's machine. Agents ask for copies over a signed API, or through eight MCP tools, and never see what the documents say.

## How it works

- The operator deposits each document, one photo or scan per side, and a handwritten signature. The vault cuts a photo of a Thai ID card, driving licence, passport, house registration book, bank passbook or land title deed into a flat copy at the original's real size. From a photo of a signature on paper, it keeps the ink and leaves out the paper.
- The operator registers an agent's public key and grants it `deposit`, `certify` or `export` for one principal.
- To issue a copy, the vault prepares a statement, the agent signs it and the vault countersigns. The PDF carries each side at real size on A4, a certification narrowed to one purpose and recipient, the signature, and a footer with the issuance id, the vault's key id, the dates and a QR code.
- Every state change goes into a hash-chained ledger.

## Checking a copy

A PDF carries its statement and both signatures, so anyone can check from the file alone that it is byte for byte what was issued. The vault adds whether it issued the copy and whether the copy has been revoked or has expired.

Paper has no proof inside it, so the footer's QR code holds a Digital seal: the issuance id and a MAC the vault makes with its own key over the name, the kind of document, the purpose, the recipient and the dates. From a photo of the paper, the vault rebuilds those words from its records, checks the MAC and returns the words to hold against the page. The seal vouches for the words, not for the picture of the original.

## What protects what

- Contents and ink are encrypted in the database, each under its own key. No command, route or tool returns them: they leave the vault only inside an issued PDF.
- The vault keeps no ID card's back, whose laser code with the front would let anyone check the card online as its holder.
- A signed request proves which agent sent it and cannot be replayed. The vault listens on loopback and refuses requests that came in through Tailscale Funnel.
- Tools take and give files by absolute path and never overwrite one. That keeps contents out of the model's context only while the host has no file-read or shell tool of its own.

## Known limits

- Sheets are A4, so a title deed is reduced to 74%.
- Overlay text renders in Thai and Latin only.
- The vault finds a side in a photo only when it lies whole, flat and within 45° of upright. HEIC is refused.
- A whole-page photo that a chat app has shrunk to about 1600 pixels is too coarse for the QR code. Only the vault that issued a paper copy can check it.

## Models

`apps/eval` plays sixteen tasks with models from six providers through OpenRouter, against the real MCP server and a fresh vault, and keeps each run in `apps/eval/runs/`.

## License

Paper Vault is licensed under the [MIT License](./LICENSE).
