import { realpathSync } from "node:fs";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { attempt } from "es-toolkit";

/** The name an MCP client lists the server under. */
const SERVER_NAME = "paper-vault";

const realpathOf = (path: string): string | null =>
  attempt(() => realpathSync(path))[1];

/**
 * This Node by a path that outlives an update: the first `node` on PATH that
 * is this same binary, such as Homebrew's `/opt/homebrew/bin/node` rather
 * than the versioned folder it points to, and else the binary's own path.
 */
export const stableNode = (path: string, execPath: string): string => {
  const real = realpathSync(execPath);
  return (
    path
      .split(delimiter)
      .filter((folder) => isAbsolute(folder))
      .map((folder) => join(folder, basename(execPath)))
      .find((node) => realpathOf(node) === real) ?? execPath
  );
};

/**
 * The MCP server configuration that starts `pvault remote mcp` on this
 * machine, in the `mcpServers` form that most MCP clients take as it stands.
 * Every path is absolute, because a client starts it from a folder of its
 * own choosing and often without the shell's PATH.
 */
export const mcpServerConfiguration = (given: {
  readonly url: string;
  readonly agentKeyPath: string;
  readonly path: string;
  readonly execPath: string;
  readonly script: string;
}) => ({
  mcpServers: {
    [SERVER_NAME]: {
      command: stableNode(given.path, given.execPath),
      args: [
        realpathSync(given.script),
        "remote",
        "mcp",
        "--url",
        given.url,
        "--agent-key",
        resolve(given.agentKeyPath),
      ],
    },
  },
});
