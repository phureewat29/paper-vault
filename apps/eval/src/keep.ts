import { constants, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { Played, Trial } from "./model.ts";
import { SCENARIOS } from "./scenarios.ts";
import { scrubbed } from "./services.ts";

/**
 * Keeps a Trial's prompt, tool calls, answer and the PDFs it saved, in a
 * folder of its own under `folder`: provider, then model, then Scenario.
 * Nothing overwrites a file, and no path names the machine's temp folder.
 */
export const keepIn =
  (folder: string) =>
  (trial: Trial, { fixture, transcript, facts }: Played): void => {
    const kept = join(folder, ...trial.model.split("/"), trial.scenario);
    mkdirSync(kept, { recursive: true });
    facts.pdfs.forEach((pdf) =>
      copyFileSync(pdf, join(kept, basename(pdf)), constants.COPYFILE_EXCL),
    );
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
