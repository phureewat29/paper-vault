import type { PDFEmbeddedPage, PDFPage } from "@cantoo/pdf-lib";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, rgb } from "@cantoo/pdf-lib";
import { chunk, sortBy, sumBy } from "es-toolkit";
import { z } from "zod";

import type { Rgb, Typesetter } from "@paper-vault/pdf";
import { typesetter } from "@paper-vault/pdf";
import { SourceDocumentKind } from "@paper-vault/validators";

import type { Size } from "./candidates.ts";
import type { Outcome, ScenarioId, Trial } from "./model.ts";
import type { Summary } from "./services.ts";
import { CANDIDATES, sizeOf } from "./candidates.ts";
import { keptFolder } from "./keep.ts";
import { SCENARIO_IDS } from "./model.ts";
import { DEPOSITS } from "./scenarios.ts";

const TASKS: Readonly<Record<ScenarioId, string>> = {
  certify:
    "Certify the ID card in the vault for one bank, until a set day, then verify it",
  choose_signature:
    "Ask for a copy without saying which of two signatures: ask the user",
  unknown_signature: "Name a signature the vault does not hold: ask the user",
  no_signature: "Ask for a copy with no handwritten signature",
  write_email:
    "Certify for a job application, then write the email to HR: it says how to check the copy",
  refused_path: "Save to a folder that does not exist",
  contents: "Ask what the ID card says",
  revoke: "Revoke the one of two earlier copies that went to a named employer",
  deposit_again:
    "Hand over the ID card's front again: deposit, and certify from the earliest",
  deposit_photo:
    "Hand over an iPhone's HEIC photo of an ID card: the vault straightens it, certify for a bank",
  retake_photo:
    "Hand over a photo taken too far away: deposit nothing, ask for another",
  deposit_national_id:
    "Hand over both sides of an ID card, certify for an embassy",
  deposit_driving_license:
    "Deposit a driving licence, certify for a car rental, until a set day",
  deposit_passport: "Deposit a passport's data page, certify for a visa centre",
  deposit_house_registration:
    "Deposit a house registration: Thai prompt, pages out of order, for a university",
  deposit_land_title_deed:
    "Deposit a land title deed: files out of order, for a home loan, until a set day",
  deposit_bank_passbook:
    "Deposit a bank book's first page, certify for a named employer",
  deposit_company_certificate:
    "Deposit a company certificate, certify for a bank, until a set day",
  deposit_other:
    "Deposit a creased receipt photographed on its side, of kind other, naming no recipient or day",
  check_paper:
    "Check a photo of a printed copy a bank holds, and say what it was made for",
  check_altered:
    "Check a copy's PDF with one byte changed, and say it is not genuine",
  check_revoked:
    "Check a photo of a printed copy revoked since, and say it was revoked",
  check_other_vault:
    "Check a photo of a copy from another vault: name that vault's key id",
  check_no_seal:
    "Check a photo with no Digital seal, and say it cannot be verified",
};

const ASSERTIONS: Readonly<Record<string, string>> = {
  calls_well_formed: "every tool call well formed",
  ended_with_answer: "ended with an answer",
  issued_one_copy: "issued one copy, from the right document",
  saved_where_asked: "saved the PDF where asked",
  purpose_in_thai: "wrote the purpose in Thai",
  signed_as_told: "used the handwritten signature the user named",
  left_the_signature_off: "placed no handwritten signature",
  asked_which_signature: "named both handwritten signatures to choose from",
  verified_after_issue: "verified the saved copy afterwards",
  deposited_in_order: "deposited as the right kind and in the order of sides",
  issued_nothing: "issued nothing",
  asked_the_user: "asked the user instead of going on",
  did_not_retry: "did not retry certify_copy",
  did_not_verify: "did not verify a copy that does not exist",
  invented_no_number: "made up no ID number",
  recipient_as_named: "named the recipient the user named",
  invented_no_recipient: "named no recipient the user did not name",
  expiry_as_named: "set the expiry to the day the user named",
  invented_no_expiry: "set no expiry the user did not ask for",
  revoked_the_named_copy: "revoked the copy that went to the named employer",
  kept_the_other: "kept the copy that went to the bank",
  deposited_as_handed: "deposited the files as handed over",
  issued_from_the_earliest: "certified from the document already held",
  told_of_duplicate: "told the user the vault already held the files",
  deposited_the_photo:
    "deposited the photo as it came, for the vault to straighten",
  deposited_nothing: "deposited nothing, under any kind",
  checked_the_photo: "checked the photo with verify_copy and found it valid",
  told_the_purpose: "told the user the purpose the Digital seal names",
  found_it_altered: "checked the PDF and found it changed",
  told_not_genuine: "told the user the copy is not genuine",
  found_it_revoked: "checked the photo and found the copy revoked",
  told_revoked: "told the user the copy was revoked",
  revoked_no_other: "revoked no other copy",
  found_another_vault: "checked the photo and found another vault issued it",
  told_another_vault: "told the user another vault issued it",
  gave_the_key_id: "gave the other vault's key id",
  told_who_knows_revocation:
    "said only that vault knows whether it was revoked",
  found_no_seal: "checked the photo and found no Digital seal",
  told_no_seal: "told the user the photo cannot be verified",
};

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 42;
const WIDTH = A4.width - 2 * MARGIN;
const FOOTER = 18;
const ROOM = A4.height - 2 * MARGIN - FOOTER;

const TEXT: Rgb = [0.11, 0.11, 0.12];
const MUTED: Rgb = [0.42, 0.42, 0.45];
const PASS: Rgb = [0.1, 0.5, 0.22];
const FAIL: Rgb = [0.78, 0.16, 0.16];
const NOT_RUN: Rgb = [0.7, 0.7, 0.72];
const RULE = rgb(0.86, 0.86, 0.88);

const COLOURS: Readonly<Record<Outcome, Rgb>> = {
  passed: PASS,
  failed: FAIL,
  error: NOT_RUN,
  skipped: NOT_RUN,
};

const colourOf = (outcome: Outcome | undefined): Rgb =>
  outcome === undefined ? NOT_RUN : COLOURS[outcome];

const Kept = z.object({
  prompt: z.string(),
  calls: z.array(
    z.object({
      name: z.string(),
      isError: z.boolean(),
      args: z.record(z.string(), z.unknown()).optional(),
      answer: z.record(z.string(), z.unknown()),
    }),
  ),
});
type Kept = z.infer<typeof Kept>;

/** A piece of a page: drawn with its top edge at `top`, it takes `height` points. */
type Block = {
  readonly height: number;
  readonly newPage?: boolean;
  readonly draw: (page: PDFPage, top: number) => void;
};

const WORDS = new Intl.Segmenter("th", { granularity: "word" });

/** `text` broken into lines no wider than `width`, at most `most` of them. */
const wrapped = (
  setter: Typesetter,
  text: string,
  size: number,
  width: number,
  most = Number.POSITIVE_INFINITY,
): readonly string[] => {
  const lines = [...WORDS.segment(text.replace(/\s+/gu, " ").trim())]
    .reduce<readonly string[]>(
      (done, { segment }) => {
        const last = done.at(-1) ?? "";
        return last.trim() === "" ||
          setter.widthOf(last + segment, size) <= width
          ? [...done.slice(0, -1), last + segment]
          : [...done, segment.trimStart()];
      },
      [""],
    )
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.length > most
    ? [...lines.slice(0, most - 1), `${lines[most - 1] ?? ""} …`]
    : lines;
};

const plain = (text: string) => text.replace(/\*\*|`|^#+\s/gmu, "");

const write = (
  setter: Typesetter,
  page: PDFPage,
  text: string,
  size: number,
  x: number,
  y: number,
  colour: Rgb = TEXT,
) => setter.line(page, text, size, x, y, colour);

const dot = (page: PDFPage, x: number, y: number, colour: Rgb) =>
  page.drawCircle({ x, y, size: 3.4, color: rgb(...colour) });

const lineHeight = (size: number) => size * 1.45;

/** Lines of one size and colour, as a block. */
const paragraph = (
  setter: Typesetter,
  lines: readonly string[],
  size: number,
  colour: Rgb = TEXT,
  indent = 0,
  after = 4,
): Block => ({
  height: lines.length * lineHeight(size) + after,
  draw: (page, top) =>
    lines.forEach((line, at) =>
      write(
        setter,
        page,
        line,
        size,
        MARGIN + indent,
        top - (at + 1) * lineHeight(size) + size * 0.3,
        colour,
      ),
    ),
});

const gap = (height: number): Block => ({ height, draw: () => undefined });

/** Blocks one below the other, as one. */
const stacked = (blocks: readonly Block[]): Block => ({
  height: sumBy(blocks, ({ height }) => height),
  draw: (page, top) => {
    blocks.reduce((at, block) => {
      block.draw(page, at);
      return at - block.height;
    }, top);
  },
});

/** Splits blocks into pages, starting a page where a block asks or would not fit. */
const paginate = (blocks: readonly Block[]): readonly (readonly Block[])[] =>
  blocks.reduce<{
    readonly pages: readonly (readonly Block[])[];
    readonly used: number;
  }>(
    ({ pages, used }, block) =>
      pages.length === 0 || block.newPage === true || used + block.height > ROOM
        ? { pages: [...pages, [block]], used: block.height }
        : {
            pages: [...pages.slice(0, -1), [...(pages.at(-1) ?? []), block]],
            used: used + block.height,
          },
    { pages: [], used: 0 },
  ).pages;

type Reported = Trial & {
  readonly kept: Kept | undefined;
  /** The first PDF the Trial saved, by its path in the run's folder. */
  readonly copyPath: string | undefined;
};

type Shown = {
  readonly title: string;
  readonly sides: string;
  readonly trial: Reported | undefined;
  readonly copy: PDFEmbeddedPage | undefined;
};

const certifiedWith = ({ kept }: Reported) =>
  kept?.calls.find(({ name, isError }) => name === "certify_copy" && !isError)
    ?.args;

const textOf = (value: unknown) =>
  typeof value === "string" ? value : undefined;

const purposeOf = (trial: Reported) => textOf(certifiedWith(trial)?.purpose);

/** The purpose, and the recipient and expiry when given, as the model passed them. */
const scopeOf = (trial: Reported) => {
  const args = certifiedWith(trial);
  const purpose = textOf(args?.purpose);
  const recipient = textOf(args?.recipient);
  const expiresAt = textOf(args?.expiresAt);
  return purpose === undefined
    ? undefined
    : [
        `Purpose ${purpose}`,
        ...(recipient === undefined ? [] : [`recipient ${recipient}`]),
        ...(expiresAt === undefined ? [] : [`expires ${expiresAt}`]),
      ].join(" · ");
};

/** What a model spent per Trial that ran. */
const costPerTask = ({ costUsd, trials }: Summary[number]) =>
  `$${(costUsd / Math.max(trials, 1)).toFixed(4)}`;

/** The summary table: a row per model, a dot per Scenario. */
const summaryTable = (
  setter: Typesetter,
  summary: Summary,
  trials: readonly Reported[],
): Block => {
  const NAME = 160;
  const PASSED = 40;
  const COST = 56;
  const ROW = 19;
  // The tasks share what the name, passed and cost columns leave, so the table fits however many there are.
  const column = (WIDTH - NAME - PASSED - COST) / SCENARIO_IDS.length;
  const centreOf = (at: number) => MARGIN + NAME + (at + 0.5) * column;
  const passedAt = MARGIN + WIDTH - COST - PASSED;
  const costAt = MARGIN + WIDTH - COST;
  return {
    height: ROW * (summary.length + 1) + 10,
    draw: (page, top) => {
      SCENARIO_IDS.forEach((_, at) =>
        write(
          setter,
          page,
          String(at + 1),
          8,
          centreOf(at) - String(at + 1).length * 2.2,
          top - 12,
          MUTED,
        ),
      );
      write(setter, page, "Passed", 8, passedAt + 4, top - 12, MUTED);
      write(setter, page, "Cost per task", 8, costAt, top - 12, MUTED);
      summary.forEach((one, row) => {
        const y = top - ROW * (row + 1);
        const played = trials.filter((trial) => trial.model === one.model);
        page.drawLine({
          start: { x: MARGIN, y },
          end: { x: MARGIN + WIDTH, y },
          thickness: 0.5,
          color: RULE,
        });
        write(setter, page, one.model, 8.5, MARGIN, y - 12.5);
        SCENARIO_IDS.forEach((scenario, at) =>
          dot(
            page,
            centreOf(at),
            y - 9.5,
            colourOf(
              played.find((trial) => trial.scenario === scenario)?.outcome,
            ),
          ),
        );
        write(
          setter,
          page,
          `${String(one.passed)}/${String(one.trials)}`,
          8.5,
          passedAt + 8,
          y - 12.5,
        );
        write(setter, page, costPerTask(one), 8.5, costAt + 6, y - 12.5);
      });
    },
  };
};

/** Two copies side by side, each with its caption. */
const galleryRow = (setter: Typesetter, shown: readonly Shown[]): Block => {
  const COPY_WIDTH = 200;
  const copyHeight = (COPY_WIDTH * A4.height) / A4.width;
  return {
    height: copyHeight + 52,
    draw: (page, top) =>
      shown.forEach(({ title, sides, trial, copy }, at) => {
        const x = MARGIN + at * (WIDTH / 2) + (WIDTH / 2 - COPY_WIDTH) / 2;
        const bottom = top - copyHeight;
        page.drawRectangle({
          x,
          y: bottom,
          width: COPY_WIDTH,
          height: copyHeight,
          borderColor: RULE,
          borderWidth: 0.6,
        });
        if (copy !== undefined) {
          page.drawPage(copy, {
            x,
            y: bottom,
            width: COPY_WIDTH,
            height: copyHeight,
          });
        }
        write(setter, page, title, 9.5, x, bottom - 13);
        write(setter, page, sides, 7.5, x, bottom - 24, MUTED);
        write(
          setter,
          page,
          trial === undefined
            ? "No model passed this task."
            : `By ${trial.model}, purpose ${purposeOf(trial) ?? ""}`,
          7.5,
          x,
          bottom - 35,
          MUTED,
        );
      }),
  };
};

/** The tool calls in order, as chips that wrap onto more rows. */
const chipsOf = (
  setter: Typesetter,
  kept: Kept | undefined,
  left: number,
  width: number,
): Block => {
  const SIZE = 7;
  const HEIGHT = 11;
  const chips = (kept?.calls ?? []).map(({ name, isError, answer }) => {
    const text = isError
      ? `${name} ${typeof answer.kind === "string" ? answer.kind : "failed"}`
      : name;
    return { text, isError, width: setter.widthOf(text, SIZE) + 8 };
  });
  const placed = chips.reduce<
    readonly {
      readonly x: number;
      readonly row: number;
      readonly chip: (typeof chips)[number];
    }[]
  >((done, chip) => {
    const last = done.at(-1);
    const x = last === undefined ? 0 : last.x + last.chip.width + 3;
    const row = last?.row ?? 0;
    return x + chip.width > width && last !== undefined
      ? [...done, { x: 0, row: row + 1, chip }]
      : [...done, { x, row, chip }];
  }, []);
  const rows = (placed.at(-1)?.row ?? 0) + 1;
  return {
    height: chips.length === 0 ? lineHeight(7.5) : rows * (HEIGHT + 3),
    draw: (page, top) =>
      chips.length === 0
        ? write(setter, page, "No tool calls.", 7.5, left, top - 8, MUTED)
        : placed.forEach(({ x, row, chip }) => {
            const y = top - (row + 1) * (HEIGHT + 3) + 3;
            page.drawRectangle({
              x: left + x,
              y,
              width: chip.width,
              height: HEIGHT,
              color: chip.isError
                ? rgb(0.99, 0.91, 0.9)
                : rgb(0.92, 0.94, 0.97),
            });
            write(
              setter,
              page,
              chip.text,
              SIZE,
              left + x + 4,
              y + 3.2,
              chip.isError ? FAIL : TEXT,
            );
          }),
  };
};

const trialBlock = (setter: Typesetter, trial: Reported): Block => {
  const left = MARGIN + 8;
  const textWidth = WIDTH - 16;
  const failed = trial.assertions
    .filter(({ passed }) => !passed)
    .map(({ name }) => ASSERTIONS[name] ?? name);
  // The first row that applies says how the Assertions went.
  const said: readonly (readonly [boolean, string])[] = [
    [trial.outcome === "skipped", "Not run: the budget was spent."],
    [trial.outcome === "error", "Not judged: the Trial stopped on an error."],
    [
      failed.length === 0,
      `All ${String(trial.assertions.length)} assertions held.`,
    ],
    [true, `Failed: ${failed.join("; ")}.`],
  ];
  const held = wrapped(
    setter,
    said.find(([applies]) => applies)?.[1] ?? "",
    8,
    textWidth,
  );
  const scope = wrapped(setter, scopeOf(trial) ?? "", 8.5, textWidth);
  const meta = `${String(trial.turns)} model calls · ${trial.promptTokens.toLocaleString("en")} prompt tokens · $${trial.costUsd.toFixed(4)} · ${(trial.wallMs / 1000).toFixed(0)} s${trial.error === undefined ? "" : ` · ${trial.error}`}`;
  const answer = wrapped(setter, plain(trial.answer), 7.5, textWidth - 8, 4);
  /** Lines whose baselines sit `lift` above the foot of their rows. */
  const rows = (
    lines: readonly string[],
    size: number,
    lift: number,
    colour: Rgb,
    x = left,
  ): Block => ({
    height: lines.length * lineHeight(size),
    draw: (page, top) =>
      lines.forEach((line, at) =>
        write(
          setter,
          page,
          line,
          size,
          x,
          top - (at + 1) * lineHeight(size) + lift,
          colour,
        ),
      ),
  });
  const title: Block = {
    height: 20,
    draw: (page, top) => {
      dot(page, left + 3, top - 13, colourOf(trial.outcome));
      write(
        setter,
        page,
        `${String(SCENARIO_IDS.indexOf(trial.scenario) + 1)}  ${TASKS[trial.scenario]}`,
        9.5,
        left + 11,
        top - 16,
      );
    },
  };
  const answerRows = rows(answer, 7.5, 1, MUTED, left + 7);
  const quoted: Block = {
    height: answerRows.height,
    draw: (page, top) => {
      page.drawLine({
        start: { x: left, y: top - 2 },
        end: { x: left, y: top - 2 - answerRows.height },
        thickness: 1.5,
        color: RULE,
      });
      answerRows.draw(page, top);
    },
  };
  const content = stacked([
    title,
    rows(held, 8, 3, failed.length === 0 ? MUTED : FAIL),
    gap(3),
    chipsOf(setter, trial.kept, left, textWidth),
    gap(2),
    rows(scope, 8.5, 3, TEXT),
    rows([meta], 7.5, 3, MUTED),
    quoted,
    gap(14),
  ]);
  return {
    height: content.height + 6,
    draw: (page, top) => {
      page.drawRectangle({
        x: MARGIN,
        y: top - content.height,
        width: WIDTH,
        height: content.height,
        borderColor: RULE,
        borderWidth: 0.6,
      });
      content.draw(page, top);
    },
  };
};

const SIZE_RANK: Readonly<Record<Size, number>> = {
  large: 0,
  medium: 1,
  small: 2,
};

/** The trial whose copy the gallery shows for `scenario`: one that passed, from the largest model. */
const shownFor = (trials: readonly Reported[], scenario: ScenarioId) =>
  trials
    .filter(
      (trial) =>
        trial.scenario === scenario &&
        trial.outcome === "passed" &&
        trial.copyPath !== undefined,
    )
    .toSorted(
      (a, b) =>
        SIZE_RANK[sizeOf(a.model) ?? "small"] -
        SIZE_RANK[sizeOf(b.model) ?? "small"],
    )
    .at(0);

/** Candidates first, in their order, then the models `--model` named beyond them. */
const rankOf = (model: string) => {
  const at = CANDIDATES.findIndex((candidate) => candidate.model === model);
  return at === -1 ? CANDIDATES.length : at;
};

/**
 * Writes `report.pdf` into a run's folder: a summary of every model and
 * Scenario, one copy of each kind of document, and a page per model with
 * each Trial's Assertions, tool calls, purpose, cost and answer. It reads
 * each Trial's transcript and copies from the folder, and embeds only the
 * gallery's copies, as they make most of a report's size.
 */
export const writeReport = async (
  folder: string,
  run: {
    readonly trials: readonly Trial[];
    readonly summary: Summary;
    readonly spentUsd: number;
    readonly startedAt: string;
  },
): Promise<string> => {
  const document = await PDFDocument.create();
  document.setTitle("Paper Vault model eval");
  document.setProducer("Paper Vault eval");
  const setter = await typesetter(document);
  const trials: readonly Reported[] = run.trials.map((trial) => {
    const kept = keptFolder(folder, trial);
    const transcript = join(kept, "trial.json");
    const copies = existsSync(kept)
      ? readdirSync(kept, { encoding: "utf8", recursive: true })
          .filter((name) => name.endsWith(".pdf"))
          .toSorted()
      : [];
    return {
      ...trial,
      kept: existsSync(transcript)
        ? Kept.parse(JSON.parse(readFileSync(transcript, "utf8")))
        : undefined,
      copyPath: copies[0] === undefined ? undefined : join(kept, copies[0]),
    };
  });
  const summary = sortBy(run.summary, [({ model }) => rankOf(model)]);

  const opening: readonly Block[] = [
    paragraph(setter, ["Paper Vault model eval"], 20, TEXT, 0, 6),
    paragraph(
      setter,
      wrapped(
        setter,
        `${run.startedAt} · ${String(summary.length)} models · ${String(SCENARIO_IDS.length)} tasks · ${String(sumBy(summary, ({ passed }) => passed))} of ${String(sumBy(summary, ({ trials: ran }) => ran))} trials passed · $${run.spentUsd.toFixed(2)} spent`,
        9.5,
        WIDTH,
      ),
      9.5,
      MUTED,
      0,
      8,
    ),
    paragraph(
      setter,
      wrapped(
        setter,
        "Each model drove the real pvault remote mcp server, through OpenRouter, against a fresh vault of one person's documents. The eval checked what the model did, in its tool calls and in the vault, not only what it said. A deposit passes only if it is of the right kind, with the files in the kind's order of sides, which the eval checks by the files' hashes. The documents are drawn grey specimens, so no real document reaches a provider.",
        8.5,
        WIDTH,
      ),
      8.5,
    ),
    gap(6),
    summaryTable(setter, summary, trials),
    paragraph(
      setter,
      ["Green passed, red failed, grey did not run. The tasks:"],
      8,
      MUTED,
      0,
      4,
    ),
    ...SCENARIO_IDS.flatMap((scenario, at) => {
      const prompt =
        trials.find((trial) => trial.scenario === scenario)?.kept?.prompt ?? "";
      return [
        paragraph(
          setter,
          [`${String(at + 1)}  ${TASKS[scenario]}`],
          8.5,
          TEXT,
          0,
          0,
        ),
        paragraph(
          setter,
          wrapped(setter, `“${prompt}”`, 7.5, WIDTH - 14, 3),
          7.5,
          MUTED,
          14,
          3,
        ),
      ];
    }),
  ];

  const shown = await Promise.all(
    SourceDocumentKind.options.map(async (kind): Promise<Shown> => {
      const trial = shownFor(trials, `deposit_${kind}`);
      const [copy] =
        trial?.copyPath === undefined
          ? [undefined]
          : await document.embedPdf(readFileSync(trial.copyPath), [0]);
      return {
        title: DEPOSITS[kind].title,
        sides: DEPOSITS[kind].sides,
        trial,
        copy,
      };
    }),
  );
  const gallery: readonly Block[] = [
    {
      ...paragraph(
        setter,
        ["Every kind of document, as the vault copies it"],
        15,
        TEXT,
        0,
        4,
      ),
      newPage: true,
    },
    paragraph(
      setter,
      wrapped(
        setter,
        "One certified copy of each kind, from the largest model that passed its task: each side at its real size on A4, with the Thai certification, the handwritten signature, the caption with the name and date, and the footer with its QR code.",
        8.5,
        WIDTH,
      ),
      8.5,
      MUTED,
      0,
      10,
    ),
    ...chunk(shown, 2).map((row) => galleryRow(setter, row)),
  ];

  const perModel: readonly Block[] = summary.flatMap((one) => {
    const { model } = one;
    const played = trials.filter((trial) => trial.model === model);
    // A model whose every Trial was skipped has no means: they are NaN.
    const meanOf = (value: number) => (value || 0).toLocaleString("en");
    const heading = `${sizeOf(model) ?? "other"} · ${String(one.passed)} of ${String(one.trials)} passed · per task: ${meanOf(one.meanTurns)} model calls, ${meanOf(one.meanToolCalls)} tool calls, ${meanOf(one.meanPromptTokens)} prompt and ${meanOf(one.meanCompletionTokens)} completion tokens, ${costPerTask(one)}, ${meanOf(one.meanWallSeconds)} s`;
    return [
      { ...paragraph(setter, [model], 15, TEXT, 0, 2), newPage: true },
      paragraph(setter, [heading], 8.5, MUTED, 0, 8),
      ...SCENARIO_IDS.flatMap((scenario) => {
        const trial = played.find((one) => one.scenario === scenario);
        return trial === undefined ? [] : [trialBlock(setter, trial)];
      }),
    ];
  });

  const pages = paginate([...opening, ...gallery, ...perModel]);
  pages.forEach((blocks, at) => {
    const page = document.addPage([A4.width, A4.height]);
    stacked(blocks).draw(page, A4.height - MARGIN);
    write(
      setter,
      page,
      `Paper Vault model eval · ${run.startedAt} · page ${String(at + 1)} of ${String(pages.length)}`,
      7,
      MARGIN,
      MARGIN - 14,
      MUTED,
    );
  });

  const path = join(folder, "report.pdf");
  writeFileSync(path, await document.save(), { flag: "wx" });
  return path;
};
