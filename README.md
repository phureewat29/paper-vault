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
</p>

Paper Vault lets your AI agent make certified copies of your Thai documents, such as an ID card or a house registration book, as signed PDFs. The originals and your handwritten signature stay encrypted on your own computer, and no tool returns them.

Banks, employers and landlords in Thailand ask for a photocopy of your ID card with สำเนาถูกต้อง ("certified true copy"), what it is for, and your signature written across it. Whoever holds that paper can copy it again or change it, and nobody can tell. Paper Vault writes the same lines on a PDF and signs the file. Any change to the file shows, and anyone can check it without Paper Vault.

## Install

You need Node.js 24.16 or later, on macOS, Windows or Linux.

```sh
npm install --global paper-vault
pvault init --name "Phureewat A"
pvault signature pad --label everyday
```

Give `init` your full name, because copies print it. It creates your vault in `~/.pvault`, makes a key for your agent and starts the vault, now and at every login. The last command prints the address of a page to draw your signature on.

`init` also prints an MCP server entry, and `pvault connect` prints it again. Add it to your AI app's settings and restart the app. In Claude Desktop, the settings file is under Settings → Developer → Edit Config. An agent that can edit its own settings can do this for you: ask it to run `pvault connect` and add the server.

Run `pvault init` again after you update `pvault` or Node. Run `pvault service uninstall` before you remove `pvault`, and on Windows before you update it. Where there is no login service, as in a container, keep `pvault serve` running yourself.

## Use

Tell your agent which file, what the copy is for and where to save it:

> Put the photo of my ID card, /Users/me/Downloads/IMG_3307.heic, in my vault. Make a certified copy for opening a bank account, valid until 31 January, and save it as /Users/me/Documents/id-copy.pdf.

The vault takes PNG, JPEG, HEIC and PDF. It finds the document in a phone photo, crops it, straightens it and turns it upright, all on your computer. If you keep several signatures, the agent asks which one to use.

The PDF shows the document at real size on A4 with your signature and these lines, unless you ask for others:

| Printed line            | In English                |
| ----------------------- | ------------------------- |
| สำเนาถูกต้อง              | Certified true copy       |
| ใช้สำหรับ {purpose} เท่านั้น | For {purpose} only        |
| ยื่นต่อ {recipient} เท่านั้น  | For {recipient} only      |
| ใช้ได้ถึง {expiresAt} น.   | Valid until {expiresAt}   |
| ห้ามนำไปใช้เพื่อการอื่น       | Not for any other purpose |

The recipient and the date appear only when you give them.

You can also run the vault yourself:

| Command                                                           | What it does                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| `pvault document add --kind national_id --label "ID card" <file>` | Adds a document                                        |
| `pvault signature list`, `pvault signature remove <id>`           | Lists your signatures, or removes one                  |
| `pvault issuance list`                                            | Lists the copies issued, and which are revoked         |
| `pvault issuance revoke <id> --reason "<why>"`                    | Revokes a copy for good                                |
| `pvault key add --name <name> --key=<public key>`                 | Lets in another agent, by its key from `pvault keygen` |
| `pvault key list`, `pvault key revoke <key id>`                   | Lists the agents' keys, or shuts one out               |
| `pvault audit verify`                                             | Checks that the vault's record of changes is whole     |
| `pvault service uninstall`, `pvault service install`              | Stops the vault, or starts it again                    |

An agent on another computer also needs `PVAULT_URL` set to an address that reaches the vault, such as one from `tailscale serve`.

A vault belongs to one person or company. For another, set `PVAULT_HOME` to a new folder and `PVAULT_PORT` to a free port, and run `pvault init` again.

## Check a copy

Every copy carries two signatures by the vault's key. Checking them needs no network and no Paper Vault:

- The PDF has a standard PDF signature (PAdES) over the whole file. Check it with `pdfsig`, pyHanko or Adobe Acrobat.
- The QR code checks a printed copy. It is a signed JWT (ES256, public key in the header) that holds the name, purpose, recipient and dates, so compare them with the words on the paper. It does not cover the picture: for that, ask for the PDF.

If you do have Paper Vault, `pvault verify <file>` checks a PDF, or a photo or scan of a printed copy.

A signature shows which key signed, not whose key it is, so a PDF reader calls the signer unknown. Compare the key id, the SHA-256 of the public key, with the one the holder sent you. Don't trust the one printed on the page, which a forger can copy. Your agent gets a paragraph with your key id and these steps to put in the email.

Nothing on a copy shows that you revoked it. Only your vault knows, so tell whoever holds it.

## Security

- A key opens the whole vault. Give one only to an agent you trust with everything in it. Each agent keeps its private key and signs every request with it.
- `vault.key` opens the database beside it. Whoever copies both can read your documents, so encrypt your backups of `~/.pvault`.
- Leave out the back of your ID card unless the recipient asks for it. Its laser code, with the front, is enough to pass an online check as you.
- The vault listens on `127.0.0.1:4780` only, unless you change it. Adding keys and signatures has no network route.
- Tools pass files by path, so the model does not see your documents, unless your AI app gives it a tool that reads files.

## Limits

- Pages are A4, so a land title deed prints at about 68% of its size and a scanned A4 page at about 83%.
- The lines on a copy can use Thai and Latin script only.
- A photo must show the whole document, in focus, at 150 pixels per inch or more. A folded or curved page keeps its bent edges.
- A chat app that shrinks a photo below about 1600 pixels makes a full page's QR code unreadable. Take a close-up of the code instead.

## Models tested

`pnpm eval` gives each model 21 tasks on the real MCP server, through OpenRouter. The results of 2026-12-24:

| Model                               |   Passed | Cost per task |
| ----------------------------------- | -------: | ------------: |
| `anthropic/claude-haiku-5.5`        | 21 of 21 |       $0.0030 |
| `anthropic/claude-sonnet-5.6`       | 21 of 21 |       $0.0584 |
| `anthropic/claude-opus-5.6`         | 21 of 21 |       $0.0980 |
| `openai/gpt-6.2-sol`                | 21 of 21 |       $0.0096 |
| `openai/gpt-6.3-astra`              | 21 of 21 |       $0.0410 |
| `google/gemini-4-hydrogen`          | 21 of 21 |       $0.0359 |
| `google/gemini-4-carbon`            | 21 of 21 |       $0.0818 |
| `deepseek/deepseek-v4.1-flash-1214` | 21 of 21 |       $0.0008 |
| `qwen/qwen4-max`                    | 21 of 21 |       $0.0143 |
| `openai/gpt-6-luna`                 | 20 of 21 |       $0.0007 |
| `qwen/qwen4-35b-a3b`                | 20 of 21 |       $0.0005 |
| `deepseek/deepseek-v4-pro-0813`     | 19 of 21 |       $0.0078 |
| `google/gemma-4-31b-it`             | 16 of 21 |       $0.0027 |

## License

[MIT](./LICENSE)
