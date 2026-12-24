import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { attempt, attemptAsync, invariant } from "es-toolkit";
import { z } from "zod";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
// A deposit, a copy and a check, with a lookup before each, leave room for one retry.
const MAX_MODEL_CALLS = 12;

const ServerEntry = z.object({
  mcpServers: z.object({
    "paper-vault": z.object({ command: z.string(), args: z.array(z.string()) }),
  }),
});

// Loose, so a reply goes back as it came: a reasoning model continues from fields this agent never reads.
const ToolCall = z.looseObject({
  id: z.string(),
  function: z.looseObject({ name: z.string(), arguments: z.string() }),
});
type ToolCall = z.infer<typeof ToolCall>;
const Reply = z.looseObject({
  role: z.literal("assistant"),
  content: z.string().nullish(),
  tool_calls: z.array(ToolCall).nullish(),
});
type Reply = z.infer<typeof Reply>;
const Completion = z.object({
  choices: z.tuple([z.object({ message: Reply })]),
});

const Arguments = z.record(z.string(), z.unknown());
const Said = z.object({
  content: z.array(z.object({ text: z.string().optional() })),
});

type Message =
  | { readonly role: "system" | "user"; readonly content: string }
  | Reply
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly content: string;
    };

export type Model = { readonly apiKey: string; readonly model: string };

/** Starts the vault's MCP server as an MCP client does: from the entry `pvault connect` prints. */
export const connected = async (printed: unknown): Promise<Client> => {
  const { command, args } =
    ServerEntry.parse(printed).mcpServers["paper-vault"];
  const client = new Client({ name: "paper-vault-example", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command, args }));
  return client;
};

const replyTo = async (
  { apiKey, model }: Model,
  messages: readonly Message[],
  tools: readonly unknown[],
): Promise<Reply> => {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model, messages, tools }),
  });
  const body = await response.text();
  invariant(
    response.ok,
    `OpenRouter answered ${String(response.status)}: ${body}`,
  );
  return Completion.parse(JSON.parse(body)).choices[0].message;
};

/** The text of a tool's answer, or why there is none. */
const textOf = ([error, result]: readonly [unknown, unknown]): string => {
  const said = Said.safeParse(result);
  return said.success
    ? said.data.content.map(({ text }) => text ?? "").join("\n")
    : `The tool call failed: ${String(error ?? result)}`;
};

/** Calls the tool the model named, and gives the model what the tool said. */
const answerTo =
  (client: Client) =>
  async ({ id, function: called }: ToolCall): Promise<Message> => {
    process.stderr.write(`${called.name} ${called.arguments}\n`);
    // Some models send an empty string for a tool that takes no fields.
    const [, parsed] = attempt((): unknown =>
      JSON.parse(called.arguments.trim() === "" ? "{}" : called.arguments),
    );
    const given = Arguments.safeParse(parsed);
    return {
      role: "tool",
      tool_call_id: id,
      content: given.success
        ? textOf(
            await attemptAsync(() =>
              client.callTool({ name: called.name, arguments: given.data }),
            ),
          )
        : `The arguments were not a JSON object: ${called.arguments}`,
    };
  };

/** What was said so far. A new one starts with nothing. */
export type Conversation = readonly Message[];

/**
 * Says `words` to the model as the user, with the vault's tools and the
 * server's instructions, calls each tool it asks for in order, and returns
 * its answer with the conversation to go on from.
 */
export const ask = async (
  client: Client,
  model: Model,
  words: string,
  earlier: Conversation = [
    { role: "system", content: client.getInstructions() ?? "" },
  ],
): Promise<{
  readonly answer: string;
  readonly conversation: Conversation;
}> => {
  const tools = (await client.listTools()).tools.map(
    ({ name, description, inputSchema }) => ({
      type: "function",
      function: {
        name,
        description: description ?? "",
        parameters: inputSchema,
      },
    }),
  );
  const turn = async (
    messages: Conversation,
    callsLeft: number,
  ): ReturnType<typeof ask> => {
    const reply = await replyTo(model, messages, tools);
    const calls = reply.tool_calls ?? [];
    return calls.length === 0 || callsLeft === 1
      ? { answer: reply.content ?? "", conversation: [...messages, reply] }
      : turn(
          [
            ...messages,
            reply,
            ...(await calls.reduce<Promise<readonly Message[]>>(
              async (answered, call) => [
                ...(await answered),
                await answerTo(client)(call),
              ],
              Promise.resolve([]),
            )),
          ],
          callsLeft - 1,
        );
  };
  return turn([...earlier, { role: "user", content: words }], MAX_MODEL_CALLS);
};
