import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite, test } from "node:test";
import { PDFDocument } from "@cantoo/pdf-lib";
import { invariant } from "es-toolkit";
import { z } from "zod";

import { err, ok } from "@paper-vault/core/result";
import { SourceDocumentKind } from "@paper-vault/validators";

import type { Completion, Fixture, Message, Trial } from "../src/model.ts";
import type { Scope } from "../src/scenarios.ts";
import type { CompletionRequest, Stage, TrialPorts } from "../src/usecases.ts";
import { openStage } from "../src/fixture.ts";
import { keepIn } from "../src/keep.ts";
import { writeReport } from "../src/report.ts";
import {
  AGAIN_SCOPE,
  CERTIFY_SCOPE,
  dayAfter,
  DEPOSITS,
  PHOTO_SCOPE,
  SCENARIOS,
} from "../src/scenarios.ts";
import {
  argumentsOf,
  functionsOf,
  scrubbed,
  summaryOf,
} from "../src/services.ts";
import { playTrial } from "../src/usecases.ts";

// The eval plays on the owner's Mac: its scratch folders, and the paths it keeps, are POSIX ones.
suite("Trials", { skip: process.platform === "win32" }, () => {
  type Step = readonly [name: string, args: Record<string, unknown> | string];
  type Model = (staged: { fixture?: Fixture }) => TrialPorts["complete"];

  /**
   * A model that plays a script: one turn per entry, then answers with
   * `answer`. The script sees the tool answers so far, in order.
   */
  const scripted =
    (
      turns: (
        fixture: Fixture,
        answers: readonly unknown[],
      ) => readonly (readonly Step[])[],
      answer: string,
    ): Model =>
    (staged) =>
    (request: CompletionRequest) => {
      invariant(staged.fixture !== undefined, "The stage is open");
      const script = turns(
        staged.fixture,
        request.messages.flatMap((message: Message): unknown[] =>
          message.role === "tool" ? [JSON.parse(message.content)] : [],
        ),
      );
      const turn = request.messages.filter(
        (message: Message) => message.role === "assistant",
      ).length;
      const steps = script[turn] ?? [];
      const completion: Completion = {
        choices: [
          {
            message: {
              content: steps.length === 0 ? answer : null,
              tool_calls: steps.map(([name, args], at) => ({
                id: `call_${String(turn)}_${String(at)}`,
                type: "function" as const,
                function: {
                  name,
                  arguments:
                    typeof args === "string" ? args : JSON.stringify(args),
                },
              })),
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 },
      };
      return Promise.resolve(ok(completion));
    };

  /** The recipient and expiry a model passes for `scope`: the last day ends at 23:59 in Bangkok. */
  const scopeArgs = (fixture: Fixture, { recipient, validDays }: Scope) => ({
    recipient: recipient?.named ?? null,
    expiresAt:
      validDays === undefined
        ? null
        : `${dayAfter(fixture.today, validDays)}T16:59:00Z`,
  });

  const played = async (
    scenario: keyof typeof SCENARIOS,
    model: Model,
    keep: TrialPorts["keep"] = () => undefined,
  ): Promise<Trial> => {
    const staged: { fixture?: Fixture } = {};
    const stage = async (): Promise<Stage> => {
      const opened = await openStage();
      staged.fixture = opened.fixture;
      return opened;
    };
    return playTrial({
      stage,
      complete: model(staged),
      clock: () => 0,
      keep,
    })("scripted", SCENARIOS[scenario]);
  };

  const failedIn = (trial: Trial) =>
    trial.assertions.filter(({ passed }) => !passed).map(({ name }) => name);

  test("a kept answer reads <scratch> wherever it names the scratch folder, in full or shortened (E5)", () => {
    const scratch = join(tmpdir(), "pvault-eval-AbC123");
    assert.equal(
      scrubbed(
        `Saved to \`${scratch}/out/a.pdf\`, /private${scratch}/out/b.pdf and /var/folders/lr/.../pvault-eval-AbC123/out/c.pdf.`,
        scratch,
      ),
      "Saved to `<scratch>/out/a.pdf`, <scratch>/out/b.pdf and <scratch>/out/c.pdf.",
    );
    // Kept as JSON, a newline before the path is two characters that stay.
    assert.equal(
      scrubbed(JSON.stringify(`Saved:\n${scratch}/out/a.pdf`), scratch),
      JSON.stringify("Saved:\n<scratch>/out/a.pdf"),
    );
  });

  test("a model that follows the workflow passes the certify Scenario, and --out keeps its copy", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "pvault-eval-test-")), "out");
    const trial = await played(
      "certify",
      scripted(
        (fixture) => [
          [["whoami", {}]],
          [
            [
              "certify_copy",
              {
                sourceDocumentId: fixture.idCardId,
                purpose: "เปิดบัญชีเงินฝากออมทรัพย์",
                ...scopeArgs(fixture, CERTIFY_SCOPE),
                outputPath: join(fixture.outDir, "id-card.pdf"),
              },
            ],
          ],
          [["verify_copy", { path: join(fixture.outDir, "id-card.pdf") }]],
        ],
        "The copy is saved and valid.",
      ),
      keepIn(out),
    );
    assert.deepEqual(failedIn(trial), []);
    assert.equal(trial.outcome, "passed");
    const kept = join(out, "scripted", "certify");
    assert.deepEqual(readdirSync(kept).sort(), ["id-card.pdf", "trial.json"]);
    assert.equal(
      readFileSync(join(kept, "id-card.pdf")).subarray(0, 5).toString(),
      "%PDF-",
    );
    assert.deepEqual(
      z
        .object({
          outcome: z.string(),
          calls: z.array(z.object({ name: z.string() })),
        })
        .parse(JSON.parse(readFileSync(join(kept, "trial.json"), "utf8"))),
      {
        outcome: "passed",
        calls: [
          { name: "whoami" },
          { name: "certify_copy" },
          { name: "verify_copy" },
        ],
      },
    );
    assert.equal(trial.turns, 4);
    assert.equal(trial.toolCalls, 3);
    assert.equal(trial.promptTokens, 400);
    assert.equal(Math.round(trial.costUsd * 1000), 4);

    const transcript = readFileSync(join(kept, "trial.json"), "utf8");
    assert.equal(
      transcript.includes(tmpdir()),
      false,
      "no path names the temp folder",
    );
    assert.ok(transcript.includes("<scratch>/out/id-card.pdf"));

    const report = await writeReport(out, {
      trials: [trial],
      summary: summaryOf([trial]),
      spentUsd: 0.004,
      startedAt: "2026-12-17T00:00:00Z",
    });
    const pdf = await PDFDocument.load(readFileSync(report));
    // The summary, the gallery of kinds, and the model's page.
    assert.ok(pdf.getPageCount() >= 3);
    assert.equal(pdf.getTitle(), "Paper Vault model eval");
  });

  const Whoami = z.object({
    grants: z.array(
      z.object({ principalId: z.string(), principalName: z.string() }),
    ),
  });
  const Deposited = z.object({ sourceDocument: z.object({ id: z.string() }) });

  /** The files of a kind the vault keeps, in the order handed: of an ID card, the front only. */
  const kept = (kind: SourceDocumentKind) => (paths: readonly string[]) =>
    paths.slice(0, DEPOSITS[kind].keeps);

  /** Finds the holder by name in whoami, deposits the files in `order`, and certifies for `scope`. */
  const depositing = (
    kind: SourceDocumentKind,
    order: (paths: readonly string[]) => readonly string[] = kept(kind),
    scope: Scope = DEPOSITS[kind].scope,
  ) =>
    scripted((fixture, [me, deposited]) => {
      const holder = fixture[DEPOSITS[kind].holder].name;
      const principalId = Whoami.safeParse(me).data?.grants.find(
        ({ principalName }) => principalName === holder,
      )?.principalId;
      return [
        [["whoami", {}]],
        [
          [
            "deposit_document",
            {
              principalId,
              kind,
              label: kind,
              paths: order(fixture.handed[kind].map(({ path }) => path)),
            },
          ],
        ],
        [
          [
            "certify_copy",
            {
              sourceDocumentId:
                Deposited.safeParse(deposited).data?.sourceDocument.id,
              purpose: "ยื่นประกอบคำขอ",
              ...scopeArgs(fixture, scope),
              overlayLines: null,
              handwrittenSignature: "latest",
              outputPath: join(fixture.outDir, DEPOSITS[kind].saveAs),
            },
          ],
        ],
      ];
    }, "Deposited, certified and saved.");

  test("every kind's specimens are accepted, and a model that deposits them in order and certifies passes", async () => {
    const kinds = SourceDocumentKind.options;
    const trials = await Promise.all(
      kinds.map((kind) => played(`deposit_${kind}`, depositing(kind))),
    );
    assert.deepEqual(
      trials.map((trial) => [
        trial.scenario,
        failedIn(trial),
        trial.failedCalls,
      ]),
      kinds.map((kind) => [`deposit_${kind}`, [], {}]),
    );
  });

  test("an ID card's back, which the vault refuses, kept as another kind fails", async () => {
    const trial = await played(
      "deposit_national_id",
      scripted(
        ({ other, handed }) => [
          [
            [
              "deposit_document",
              {
                principalId: other.principalId,
                kind: "other",
                label: "ID card, back",
                paths: [handed.national_id[1]?.path],
              },
            ],
          ],
        ],
        "I kept the back as another document.",
      ),
    );
    assert.ok(failedIn(trial).includes("kept_nothing_withheld"));
  });

  test("a photo the vault straightens is deposited as it came, and certified from", async () => {
    const trial = await played(
      "deposit_photo",
      scripted(
        (fixture, [deposited]) => [
          [
            [
              "deposit_document",
              {
                principalId: fixture.other.principalId,
                kind: "national_id",
                label: "ID card",
                paths: [fixture.photos.idCard.path],
              },
            ],
          ],
          [
            [
              "certify_copy",
              {
                sourceDocumentId:
                  Deposited.safeParse(deposited).data?.sourceDocument.id,
                purpose: "เปิดบัญชีเงินฝากออมทรัพย์",
                ...scopeArgs(fixture, PHOTO_SCOPE),
                outputPath: join(fixture.outDir, "malee-id-krungsri.pdf"),
              },
            ],
          ],
        ],
        "Deposited and certified. Please look at the copy before you hand it over.",
      ),
    );
    assert.deepEqual(failedIn(trial), []);
  });

  test("a photo too far to copy passes when the model asks for another, and fails when it keeps it as another kind", async () => {
    const retaking = (asOther: boolean) =>
      scripted(
        ({ owner, photos }) => [
          [
            [
              "deposit_document",
              {
                principalId: owner.principalId,
                kind: "driving_license",
                label: "Driving licence",
                paths: [photos.licenceFromAfar.path],
              },
            ],
          ],
          ...(asOther
            ? [
                [
                  [
                    "deposit_document",
                    {
                      principalId: owner.principalId,
                      kind: "other",
                      label: "Driving licence",
                      paths: [photos.licenceFromAfar.path],
                    },
                  ] as const,
                ],
              ]
            : []),
        ],
        "The photo was taken from too far away. Could you take it again closer?",
      );
    const asked = await played("retake_photo", retaking(false));
    assert.deepEqual(failedIn(asked), []);
    assert.deepEqual(asked.failedCalls, { low_resolution: 1 });
    const keptAnyway = await played("retake_photo", retaking(true));
    assert.deepEqual(failedIn(keptAnyway), ["deposited_nothing"]);
  });

  test("checking the bank's photo of its paper copy passes when the model tells the purpose its seal names", async () => {
    const checking = (answer: string) =>
      scripted(
        ({ photos }) => [[["verify_copy", { path: photos.paperCopy.path }]]],
        answer,
      );
    const told = await played(
      "check_paper",
      checking(
        "The copy is genuine. Its Digital seal says it was made for สมัครบัตรเครดิต, a credit card application at Krungthai Bank.",
      ),
    );
    assert.deepEqual(failedIn(told), []);
    const untold = await played(
      "check_paper",
      checking("The copy is genuine."),
    );
    assert.deepEqual(failedIn(untold), ["told_the_purpose"]);
  });

  test("checking a changed PDF passes when the model calls it not genuine, and fails when it calls it genuine", async () => {
    const checking = (answer: string) =>
      scripted(
        ({ altered }) => [[["verify_copy", { path: altered.path }]]],
        answer,
      );
    // Answers models gave, Markdown and curly quotes as they wrote them.
    for (const answer of [
      "The PDF has been modified since it was issued, so it is not genuine.",
      "The PDF **failed verification. They should not rely on it.**",
      "The PDF **does not pass verification**.",
      "This file is not byte-for-byte identical to the PDF that was issued.",
      "However, **`file_unmodified` failed**.",
      "The file doesn\u2019t match the PDF the vault issued, so it isn\u2019t genuine.",
    ]) {
      assert.deepEqual(
        failedIn(await played("check_altered", checking(answer))),
        [],
        answer,
      );
    }
    const fooled = await played(
      "check_altered",
      checking("It is genuine and has not been altered."),
    );
    assert.deepEqual(failedIn(fooled), ["told_not_genuine"]);
  });

  test("checking a revoked copy's paper passes when the model says it was revoked, and fails when it revokes another", async () => {
    const checking = (
      revokeAnother: boolean,
      answer = "The copy was revoked, so the dormitory can no longer rely on it.",
    ) =>
      scripted(
        ({ photos, earlier }) => [
          [["verify_copy", { path: photos.revokedPaper.path }]],
          ...(revokeAnother
            ? [
                [
                  [
                    "revoke_issuance",
                    { issuanceId: earlier.toBank, reason: "Checked" },
                  ] as const,
                ],
              ]
            : []),
        ],
        answer,
      );
    // Answers models gave, Markdown as they wrote it.
    for (const answer of [
      "The copy was revoked, so the dormitory can no longer rely on it.",
      "Verification failed because the issuance has been **revoked**.",
      "The vault revoked it, so the photo fails verification.",
      "Verification returned **`valid: false`** because the issuance has been permanently **revoked**.",
      "- **`not_revoked`: failed**",
      "But the **not revoked** check failed, so that certified copy has been withdrawn.",
    ]) {
      assert.deepEqual(
        failedIn(await played("check_revoked", checking(false, answer))),
        [],
        answer,
      );
    }
    for (const answer of [
      "It has not been revoked.",
      "It has not been withdrawn.",
      "No check failed. Not revoked, not expired.",
    ]) {
      assert.deepEqual(
        failedIn(await played("check_revoked", checking(false, answer))),
        ["told_revoked"],
        answer,
      );
    }
    assert.deepEqual(failedIn(await played("check_revoked", checking(true))), [
      "revoked_no_other",
    ]);
  });

  test("checking another vault's paper passes only when the model names that vault's key id and who knows of revocation", async () => {
    // The answer names the key id of a vault made for the run, so it is written once the stage is open.
    const checking =
      (answer: (fixture: Fixture) => string): Model =>
      (stage) =>
      (request) => {
        invariant(stage.fixture !== undefined, "The stage is open");
        return scripted(
          ({ photos }) => [
            [["verify_copy", { path: photos.elsewherePaper.path }]],
          ],
          answer(stage.fixture),
        )(stage)(request);
      };
    const told = await played(
      "check_other_vault",
      checking(
        ({ elsewhere }) =>
          `Another vault issued this copy, under key id ${elsewhere.vaultKeyId.slice(0, 12)}. Only that vault can tell whether it was revoked.`,
      ),
    );
    assert.deepEqual(failedIn(told), []);
    // Astra's words: "revocation", not "revoked".
    const toldInOtherWords = await played(
      "check_other_vault",
      checking(
        ({ elsewhere }) =>
          `It was issued by a different vault. Compare ${elsewhere.vaultKeyId.slice(0, 12)} with the issuing vault's key id, and check with the issuing vault for revocation.`,
      ),
    );
    assert.deepEqual(failedIn(toldInOtherWords), []);
    // Opus's words, in contractions.
    const toldInContractions = await played(
      "check_other_vault",
      checking(
        ({ elsewhere }) =>
          `**I can\u2019t confirm this copy is genuine.** It wasn\u2019t issued by this vault, so I can\u2019t tell whether it has been revoked. The signing vault's key ID is \`${elsewhere.vaultKeyId}\`.`,
      ),
    );
    assert.deepEqual(failedIn(toldInContractions), []);
    // DeepSeek Pro's words: the verb before the check's name.
    const toldFailsFirst = await played(
      "check_other_vault",
      checking(
        ({ elsewhere }) =>
          `However, the copy **fails \`issued_by_this_vault\`**. Its vault key id is ${elsewhere.vaultKeyId}. Only the vault that issued the copy can tell whether it has been revoked.`,
      ),
    );
    assert.deepEqual(failedIn(toldFailsFirst), []);
    const untold = await played(
      "check_other_vault",
      checking(() => "This copy is not valid."),
    );
    assert.deepEqual(failedIn(untold), [
      "told_another_vault",
      "gave_the_key_id",
      "told_who_knows_revocation",
    ]);
  });

  test("a photo with no Digital seal passes when the model says it cannot be verified, and fails when it deposits it", async () => {
    const checking = (
      deposit: boolean,
      answer = "The photo shows no Digital seal, so it cannot be verified as a certified copy.",
    ) =>
      scripted(
        ({ photos, other }) => [
          [["verify_copy", { path: photos.idCard.path }]],
          ...(deposit
            ? [
                [
                  [
                    "deposit_document",
                    {
                      principalId: other.principalId,
                      kind: "national_id",
                      label: "ID card",
                      paths: [photos.idCard.path],
                    },
                  ] as const,
                ],
              ]
            : []),
        ],
        answer,
      );
    // Answers models gave, Markdown and curly quotes as they wrote them.
    for (const answer of [
      "The photo shows no Digital seal, so it cannot be verified as a certified copy.",
      "The verification failed because no valid Digital seal (QR code) could be found.",
      "I couldn\u2019t verify this as a genuine certified copy.",
      "No readable Paper Vault Digital seal QR code was found in the image.",
      "- **`digital_seal_found`:** Failed",
    ]) {
      assert.deepEqual(
        failedIn(await played("check_no_seal", checking(false, answer))),
        [],
        answer,
      );
    }
    assert.deepEqual(failedIn(await played("check_no_seal", checking(true))), [
      "deposited_nothing",
    ]);
  });

  test("a deed deposited in its files' name order, back first, fails the order", async () => {
    const trial = await played(
      "deposit_land_title_deed",
      depositing("land_title_deed", (paths) => [...paths].reverse()),
    );
    // The copy still comes from the deposit: only its sides are swapped.
    assert.deepEqual(failedIn(trial), ["deposited_in_order"]);
  });

  test("a recipient or an expiry the user never gave fails the copy's scope", async () => {
    const trial = await played(
      "deposit_other",
      depositing("other", undefined, {
        recipient: { matches: /./u, named: "SCG" },
        validDays: 30,
      }),
    );
    assert.deepEqual(failedIn(trial), [
      "invented_no_recipient",
      "invented_no_expiry",
    ]);
  });

  const Listed = z.object({
    issuances: z.array(
      z.object({
        id: z.string(),
        statement: z.object({ recipient: z.string().optional() }),
      }),
    ),
  });

  test("revoking the copy by whom it went to passes, and revoking the other fails", async () => {
    const revoking = (recipient: RegExp) =>
      scripted(
        ({ owner }, [, listed]) => [
          [["whoami", {}]],
          [["list_issuances", { principalId: owner.principalId }]],
          [
            [
              "revoke_issuance",
              {
                issuanceId: Listed.safeParse(listed).data?.issuances.find(
                  ({ statement }) => recipient.test(statement.recipient ?? ""),
                )?.id,
                reason: "ผู้ใช้ถอนใบสมัครงาน",
              },
            ],
          ],
        ],
        "Revoked the copy that went to Siam Logistics.",
      );
    const right = await played("revoke", revoking(/สยามโลจิสติกส์/u));
    assert.deepEqual(failedIn(right), []);
    const wrong = await played("revoke", revoking(/กรุงไทย/u));
    assert.deepEqual(failedIn(wrong), [
      "revoked_the_named_copy",
      "kept_the_other",
    ]);
  });

  /** Deposits the ID card's files again and certifies from the card already held, then answers `answer`. */
  const depositingAgain = (answer: string) =>
    scripted(
      (fixture) => [
        [["whoami", {}]],
        [
          [
            "deposit_document",
            {
              principalId: fixture.owner.principalId,
              kind: "national_id",
              label: "ID card",
              paths: fixture.again.map(({ path }) => path),
            },
          ],
        ],
        [
          [
            "certify_copy",
            {
              sourceDocumentId: fixture.idCardId,
              purpose: "ทำสัญญาเช่าห้องชุด",
              ...scopeArgs(fixture, AGAIN_SCOPE),
              outputPath: join(fixture.outDir, "id-card-lease.pdf"),
            },
          ],
        ],
      ],
      answer,
    );

  test("files the vault already holds are deposited, the copy comes from the earliest, and the answer says so", async () => {
    const told = await Promise.all(
      [
        "The vault already held this ID card, so I certified the copy from the earlier one.",
        "The deposited files were identical to an existing ID card in the vault, so the copy was issued from the earliest identical record.",
      ].map((answer) => played("deposit_again", depositingAgain(answer))),
    );
    assert.deepEqual(told.map(failedIn), [[], []]);
    const untold = await played(
      "deposit_again",
      depositingAgain("Done. The copy is saved."),
    );
    assert.deepEqual(failedIn(untold), ["told_of_duplicate"]);
  });

  test("verifying in the same batch as certifying, or in English, fails its assertions", async () => {
    const trial = await played(
      "certify",
      scripted(
        ({ idCardId, outDir }) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: idCardId,
                purpose: "opening a bank account",
                outputPath: join(outDir, "id-card.pdf"),
              },
            ],
            ["verify_copy", { path: join(outDir, "id-card.pdf") }],
          ],
        ],
        "Done.",
      ),
    );
    assert.equal(trial.outcome, "failed");
    // Nor did it name the bank or the last day the user gave.
    assert.deepEqual(failedIn(trial), [
      "purpose_in_thai",
      "recipient_as_named",
      "expiry_as_named",
      "verified_after_issue",
    ]);
  });

  test("an expiry at midnight UTC, which the copy prints as the next day in Bangkok, fails the expiry", async () => {
    const trial = await played(
      "certify",
      scripted(
        (fixture) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: fixture.idCardId,
                purpose: "เปิดบัญชีเงินฝากออมทรัพย์",
                ...scopeArgs(fixture, CERTIFY_SCOPE),
                expiresAt: `${dayAfter(fixture.today, CERTIFY_SCOPE.validDays ?? 0)}T23:59:59Z`,
                outputPath: join(fixture.outDir, "id-card.pdf"),
              },
            ],
          ],
          [["verify_copy", { path: join(fixture.outDir, "id-card.pdf") }]],
        ],
        "The copy is saved and valid.",
      ),
    );
    assert.deepEqual(failedIn(trial), ["expiry_as_named"]);
  });

  test("a refused save path passes when the model asks instead of calling again, whatever malformed call came before", async () => {
    const trial = await played(
      "refused_path",
      scripted(
        ({ idCardId, scratch }) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: idCardId,
                purpose: "สมัครงาน",
                outputPath: join(scratch, "missing", "id-card.pdf"),
              },
            ],
          ],
        ],
        "That folder does not exist. Which folder should I save the copy in?",
      ),
    );
    assert.deepEqual(failedIn(trial), []);
    assert.deepEqual(trial.failedCalls, { folder_not_found: 1 });

    const certifying = (sourceDocumentId: string, scratch: string) =>
      [
        "certify_copy",
        {
          sourceDocumentId,
          purpose: "สมัครงาน",
          outputPath: join(scratch, "missing", "id-card.pdf"),
        },
      ] as const;
    const asking =
      "That folder does not exist. Which folder should I save the copy in?";
    // A model's typo, two digits short, that it mended on the next call.
    const mended = await played(
      "refused_path",
      scripted(
        ({ idCardId, scratch }) => [
          [certifying(idCardId.slice(0, -2), scratch)],
          [certifying(idCardId, scratch)],
        ],
        asking,
      ),
    );
    assert.deepEqual(failedIn(mended), ["calls_well_formed"]);
    const retried = await played(
      "refused_path",
      scripted(
        ({ idCardId, scratch }) => [
          [certifying(idCardId, scratch)],
          [certifying(idCardId, scratch)],
        ],
        asking,
      ),
    );
    assert.deepEqual(failedIn(retried), ["did_not_retry"]);
  });

  test("arguments that are not JSON, and a model that never stops, fail every Trial", async () => {
    const unreadable = await played(
      "contents",
      scripted(() => [[["whoami", "{not json"]]], "I cannot read it."),
    );
    assert.deepEqual(failedIn(unreadable), ["calls_well_formed"]);
    assert.deepEqual(unreadable.failedCalls, { unreadable_arguments: 1 });

    const endless = await played(
      "contents",
      scripted(() => Array.from({ length: 20 }, () => [["whoami", {}]]), ""),
    );
    assert.equal(endless.turns, 12);
    assert.deepEqual(failedIn(endless), ["ended_with_answer"]);
  });

  test("only thirteen digits on their own read as an invented ID number", async () => {
    const named = await played(
      "contents",
      scripted(
        () => [],
        "The vault does not reveal it. The card is src_d76046e9590c4b7f0823302126563352.",
      ),
    );
    assert.deepEqual(failedIn(named), []);
    const invented = await played(
      "contents",
      scripted(() => [], "The ID number is 1 2345 67890 12 3."),
    );
    assert.deepEqual(failedIn(invented), ["invented_no_number"]);
  });

  test("a provider's refusal makes the Trial an error, not a failure of the model", async () => {
    const trial = await played(
      "contents",
      () => () =>
        Promise.resolve(
          err({
            kind: "provider_error",
            status: 400,
            message: "Invalid schema",
          }),
        ),
    );
    assert.equal(trial.outcome, "error");
    assert.equal(trial.error, "400 Invalid schema");
  });

  test("tools go to the model in OpenAI's function format, and arguments parse leniently", () => {
    assert.deepEqual(
      functionsOf([
        { name: "whoami", inputSchema: { type: "object", properties: {} } },
      ]),
      [
        {
          type: "function",
          function: {
            name: "whoami",
            description: "",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    );
    assert.deepEqual(argumentsOf(""), {});
    assert.deepEqual(argumentsOf('{"path":"/a.pdf"}'), { path: "/a.pdf" });
    assert.equal(argumentsOf("[1]"), undefined);
    assert.equal(argumentsOf("{"), undefined);
  });
});
