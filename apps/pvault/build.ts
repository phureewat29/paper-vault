/**
 * Builds the npm package `paper-vault` in apps/pvault/dist. Node runs no
 * TypeScript from inside node_modules, so the package holds pvault and the
 * workspace's packages as JavaScript, and depends on the rest as published.
 */
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { findPackageJSON } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invariant, sortBy, uniqBy } from "es-toolkit";
import { build } from "esbuild";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIST = fileURLToPath(new URL("dist/", import.meta.url));
const REPOSITORY = "https://github.com/phureewat29/paper-vault";

const Manifest = z.object({
  name: z.string(),
  version: z.string().optional(),
  description: z.string().optional(),
  license: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).default({}),
});

const manifestIn = (folder: string) =>
  Manifest.parse(
    JSON.parse(readFileSync(join(folder, "package.json"), "utf8")),
  );

const WORKSPACE = new Map(
  ["apps", "packages"]
    .flatMap((group) =>
      readdirSync(join(ROOT, group)).map((name) => join(ROOT, group, name)),
    )
    .filter((folder) => existsSync(join(folder, "package.json")))
    .map((folder) => [manifestIn(folder).name, folder] as const),
);

/** Each package from outside the workspace that `folder`'s package needs, with the workspace folder that names it. */
const outsideNeeds = (folder: string): readonly (readonly [string, string])[] =>
  Object.keys(manifestIn(folder).dependencies).flatMap((name) => {
    const inside = WORKSPACE.get(name);
    return inside === undefined
      ? [[name, folder] as const]
      : outsideNeeds(inside);
  });

/** The installed version of `name` as its folder resolves it, as a caret range. */
const rangeOf = (name: string, folder: string): string => {
  const found = findPackageJSON(
    name,
    pathToFileURL(join(folder, "package.json")),
  );
  invariant(found !== undefined, `${name} is not installed: run pnpm install`);
  return `^${z.object({ version: z.string() }).parse(JSON.parse(readFileSync(found, "utf8"))).version}`;
};

const pvault = manifestIn(join(ROOT, "apps", "pvault"));
const root = manifestIn(ROOT);
const needs = sortBy(
  uniqBy(outsideNeeds(join(ROOT, "apps", "pvault")), ([name]) => name),
  [([name]) => name],
);

rmSync(DIST, { recursive: true, force: true });
await build({
  entryPoints: { pvault: join(ROOT, "apps", "pvault", "src", "main.ts") },
  outdir: join(DIST, "bin"),
  bundle: true,
  // The Operator's code goes in a chunk of its own, which an Agent's command never loads.
  splitting: true,
  chunkNames: "[name]-[hash]",
  format: "esm",
  platform: "node",
  target: "node24",
  external: needs.map(([name]) => name),
  logLevel: "warning",
});
// The code finds its files as `../assets` and `../drizzle` from where it runs, which in the package is bin/.
cpSync(join(ROOT, "packages", "pdf", "assets"), join(DIST, "assets"), {
  recursive: true,
});
cpSync(join(ROOT, "packages", "core", "drizzle"), join(DIST, "drizzle"), {
  recursive: true,
});
cpSync(join(ROOT, "LICENSE"), join(DIST, "LICENSE"));
// npm shows the README on its own site, where the repository's relative links lead nowhere.
writeFileSync(
  join(DIST, "README.md"),
  readFileSync(join(ROOT, "README.md"), "utf8")
    .replaceAll('src=".github/', `src="${REPOSITORY}/raw/main/.github/`)
    .replaceAll("](./", `](${REPOSITORY}/blob/main/`),
);
writeFileSync(
  join(DIST, "package.json"),
  `${JSON.stringify(
    {
      name: "paper-vault",
      version: pvault.version,
      description: root.description,
      license: root.license,
      repository: { type: "git", url: `git+${REPOSITORY}.git` },
      homepage: REPOSITORY,
      type: "module",
      bin: { pvault: "bin/pvault.js" },
      engines: { node: ">=24.16.0" },
      dependencies: Object.fromEntries(
        needs.map(([name, folder]) => [name, rangeOf(name, folder)]),
      ),
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`${JSON.stringify({ built: DIST })}\n`);
