/**
 * Builds the npm package `paper-vault` in apps/pvault/dist. Node runs no
 * TypeScript from inside node_modules, so the package holds pvault and
 * what it runs as minified JavaScript with source maps.
 */
import type { Plugin } from "esbuild";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invariant, isNotNil, sortBy, uniq, uniqBy } from "es-toolkit";
import { build } from "esbuild";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIST = fileURLToPath(new URL("dist/", import.meta.url));
const REPOSITORY = "https://github.com/phureewat29/paper-vault";

/** These read files or load binaries from their own folders, so npm installs them. */
const EXTERNAL = [
  "@visioncortex/vtracer",
  "better-sqlite3",
  "fontkit",
  "libheif-js",
  "sharp",
];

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

/** Copies each file that the code finds with `import.meta.resolve` into the package's assets, and points the code there. */
const resolvedFiles: Plugin = {
  name: "resolved-files",
  setup: (building) => {
    building.onLoad(
      { filter: /[\\/]packages[\\/][^\\/]+[\\/]src[\\/].*\.ts$/ },
      ({ path }) => ({
        loader: "ts",
        contents: readFileSync(path, "utf8").replaceAll(
          /import\.meta\s*\.resolve\(\s*"([^"]+)",?\s*\)/gu,
          (_, specifier: string) => {
            const name = basename(specifier);
            copyFileSync(
              createRequire(path).resolve(specifier),
              join(DIST, "assets", name),
            );
            return `new URL("../assets/${name}", import.meta.url).href`;
          },
        ),
      }),
    );
  },
};

const LICENSE_FILE = /^(?:licen[cs]e|copying|notice)/iu;

/** The folder of the installed package that holds `path`, or none for the workspace's own code. */
const packageFolderOf = (path: string): string | undefined =>
  /^.*node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/u.exec(path)?.[0];

/** The licence of a bundled package, which must travel with its code. */
const licenceIn = (folder: string): string => {
  const { name, version, license } = manifestIn(folder);
  const texts = readdirSync(folder)
    .filter((file) => LICENSE_FILE.test(file))
    .map((file) => readFileSync(join(folder, file), "utf8").trim());
  return [`${name} ${version} (${license})`, ...texts].join("\n\n");
};

const pvault = manifestIn(join(ROOT, "apps", "pvault"));
const root = manifestIn(ROOT);
const needs = sortBy(
  uniqBy(outsideNeeds(join(ROOT, "apps", "pvault")), ([name]) => name).filter(
    ([name]) => EXTERNAL.includes(name),
  ),
  [([name]) => name],
);

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, "assets"), { recursive: true });
// The code finds its files as `../assets` and `../drizzle` from where it runs, which in the package is bin/.
["pdf", "imaging"].forEach((name) => {
  cpSync(join(ROOT, "packages", name, "assets"), join(DIST, "assets"), {
    recursive: true,
  });
});
const { metafile } = await build({
  entryPoints: { pvault: join(ROOT, "apps", "pvault", "src", "main.ts") },
  outdir: join(DIST, "bin"),
  bundle: true,
  // The Operator's code goes in a chunk of its own, which an Agent's command never loads.
  splitting: true,
  chunkNames: "[name]-[hash]",
  format: "esm",
  platform: "node",
  target: "node24",
  minify: true,
  keepNames: true,
  sourcemap: true,
  metafile: true,
  external: [...EXTERNAL],
  plugins: [resolvedFiles],
  // The CommonJS packages bundled here call require, which an ES module has not.
  banner: {
    js: 'import{createRequire as pvaultRequire}from"node:module";const require=pvaultRequire(import.meta.url);',
  },
  logLevel: "warning",
});
writeFileSync(
  join(DIST, "THIRD-PARTY-LICENSES.txt"),
  uniq(
    Object.values(metafile.outputs)
      .flatMap(({ inputs }) => Object.entries(inputs))
      .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
      .map(([path]) => packageFolderOf(path))
      .filter(isNotNil),
  )
    .map(licenceIn)
    .toSorted()
    .join(`\n\n${"-".repeat(72)}\n\n`),
);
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
