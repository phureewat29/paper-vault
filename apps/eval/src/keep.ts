import { constants, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { Played, Trial } from "./model.ts";
import { SCENARIOS } from "./scenarios.ts";
import { scrubbed } from "./services.ts";

/** The folder a run keeps a Trial in: provider, then model, then Scenario. */
export const keptFolder = (
  folder: string,
  { model, scenario }: Pick<Trial, "model" | "scenario">,
): string => join(folder, ...model.split("/"), scenario);

/**
 * Keeps a Trial's prompt, tool calls, answer and the PDFs it saved, in a
 * folder of its own under `folder`. A PDF keeps its place in the scratch
 * folder, as the tool calls name it. Nothing overwrites a file, and no path names the machine's temp folder.
 */
export const keepIn =
  (folder: string) =>
  (trial: Trial, { fixture, transcript, facts }: Played): void => {
    const kept = keptFolder(folder, trial);
    mkdirSync(kept, { recursive: true });
    facts.pdfs.forEach((pdf) => {
      const copy = join(kept, relative(fixture.scratch, pdf));
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(pdf, copy, constants.COPYFILE_EXCL);
    });
    const json = JSON.stringify(
      {
        ...trial,
        prompt: SCENARIOS[trial.scenario].prompt(fixture),
        calls: transcript.calls,
      },
      null,
      2,
    );
    writeFileSync(
      join(kept, "trial.json"),
      `${scrubbed(json, fixture.scratch)}\n`,
      { flag: "wx" },
    );
  };
