import { Server } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { attemptAsync } from "es-toolkit";

import type { AgentSetup } from "../operations.ts";
import packageJson from "../../../package.json" with { type: "json" };
import { connectAgent } from "../operations.ts";
import { said } from "./tool.ts";
import { TOOLS } from "./tools.ts";

/** The first 512 characters stand alone: some hosts show no more. */
const INSTRUCTIONS = `Paper Vault issues certified copies of documents as signed PDFs, from a vault on the user's machine that keeps one principal's documents. Call whoami first: it names the principal, who signs every copy; a document may name another, such as their company. Name every file by absolute path. No tool returns a document's contents or a handwritten signature's strokes. The vault must be running at the URL set by PVAULT_URL or --url, which whoami reports as vault.url; request_failed means nothing answered there.

To certify a copy: whoami; deposit_document with the files the user gives, one photo per side, in order, or list_documents when the user asks for a copy of a document already in the vault; list_signatures; certify_copy. list_issuances shows what was issued and where the vault keeps each PDF, and revoke_issuance withdraws a copy for good.

When the user asks about a copy someone holds, find the issuance id at its foot in list_issuances: only the vault knows whether it issued that id or revoked it. A forger can print any id, so never call the copy genuine from that. No tool here checks its signatures: tell the user that 'pvault verify' does, offline, on the PDF or a photo of it.

When the user gives you files to deposit, deposit them: list_documents cannot show whether they are the same files, and duplicateOf will. If duplicateOf in deposit_document's result is not empty, the vault already held this document. Tell the user, name the earlier ones to them, and unless the user names another, certify from the earliest, the first.

For certify_copy: narrow the copy to the one use asked for. Write purpose as a short phrase naming that use that reads correctly as it stands in place of {purpose} in the defaultCertification that whoami reports, in that certification's language, translating the user's words if they are in another language, and tell the user the exact words you used: for a Thai certification, 'to open a bank account' becomes เปิดบัญชีธนาคาร. Which handwritten signature goes on it is decided for each copy: give the hws_ id of the one the user names, or of the only one list_signatures gives; when it gives several and the user named none, or gives none, ask the user before certifying; 'none' only when the user wants none. Pass recipient (whom the copy goes to) and expiresAt as the user gives them, as the copy prints both, and never invent either; pass JSON null for them and overlayLines when not given, and give outputPath as the absolute path of a new file. You need not check the path first: before anything is issued, certify_copy refuses it as folder_not_found, folder_unwritable or file_exists. Then ask the user for another path, and use only what the user answers: never pick a folder or file name yourself, never look at, create or change a folder or file with a shell or any tool outside paper-vault, and never call certify_copy again until the user answers. Until then, skip any step that uses this copy, say so, and never use or report another copy in its place. Never call certify_copy with outputPath null unless the user asks for the copy to stay only in the vault.

Never ask for, guess or repeat what a document says, and never ask the user to paste or upload a document into the chat. The vault never tells you, and a certified copy must hold only what the person asked for. If the user asks what a document says, tell them that the vault does not reveal it, and offer to certify a copy.

Every result is one JSON object. A failure has isError true and a kind, often with a hint that says what to do and who does it. A success can carry a hint too: follow it. When a hint says to ask the user or the operator, do not retry the refused step or work around it with any tool, such as a shell, and choose no value the user did not give. Finish the other steps the user asked for that do not depend on it, then ask, and end the turn. A step that uses what the refused step would have made, such as sending its PDF, depends on it: skip it, say so, and never use another copy in its place. Never issue a copy the user did not ask for.`;

const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.listing.name, tool]));

/**
 * The low-level Server, not McpServer: each tool advertises its own schema
 * and parses its own arguments, and an unknown tool answers with a kind.
 * The key file is read for each call, so a missing key is told to the
 * model as a failure instead of stopping the server.
 */
const serverFor = (setup: AgentSetup): Server => {
  const server = new Server(
    {
      name: "paper-vault",
      title: "Paper Vault",
      description: packageJson.description,
      version: packageJson.version,
    },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: INSTRUCTIONS,
    },
  );

  server.setRequestHandler("tools/list", () => ({
    tools: TOOLS.map((tool) => tool.listing),
  }));

  server.setRequestHandler("tools/call", async ({ params }) => {
    const tool = TOOL_BY_NAME.get(params.name);
    const [error, answer] = await attemptAsync(async () =>
      tool === undefined
        ? said({ kind: "unknown_tool", tools: [...TOOL_BY_NAME.keys()] }, true)
        : tool.answer(() => connectAgent(setup), params.arguments ?? {}),
    );
    return answer ?? said({ kind: "unexpected", message: String(error) }, true);
  });

  return server;
};

/**
 * Serves the Agent's operations as MCP tools on stdio until the client
 * closes stdin. The opening message picks the era: a 2025 client's
 * `initialize`, or a 2026-07-28 client's `server/discover` (F3).
 */
export const serveMcp = (setup: AgentSetup): void => {
  serveStdio(() => serverFor(setup), { legacy: "serve" });
};
