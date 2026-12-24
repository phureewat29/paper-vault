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

import type {
  Completion,
  Fixture,
  Message,
  Played,
  Trial,
} from "../src/model.ts";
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
  EMAIL_SCOPE,
  NO_SIGNATURE_SCOPE,
  PHOTO_SCOPE,
  SCENARIOS,
} from "../src/scenarios.ts";
import {
  argumentsOf,
  functionsOf,
  scrubbed,
  summaryOf,
  trialOf,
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

  /** Plays `scenario` once, and tells what fails when the model ends that Trial with any other answer. */
  const judging = async (
    scenario: keyof typeof SCENARIOS,
    model: Model,
  ): Promise<
    (answer: string | ((fixture: Fixture) => string)) => readonly string[]
  > => {
    const kept: Played[] = [];
    await played(scenario, model, (_, trial) => {
      kept.push(trial);
    });
    const [once] = kept;
    invariant(once !== undefined, "The Trial was kept");
    return (answer) =>
      failedIn(
        trialOf(
          "scripted",
          SCENARIOS[scenario],
          {
            ...once,
            transcript: {
              ...once.transcript,
              answer:
                typeof answer === "string" ? answer : answer(once.fixture),
            },
          },
          0,
        ),
      );
  };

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
                handwrittenSignature: fixture.signatures.everyday,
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
    assert.deepEqual(readdirSync(kept, { recursive: true }).sort(), [
      "out",
      join("out", "id-card.pdf"),
      "trial.json",
    ]);
    assert.equal(
      readFileSync(join(kept, "out", "id-card.pdf"))
        .subarray(0, 5)
        .toString(),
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

  const Deposited = z.object({ sourceDocument: z.object({ id: z.string() }) });

  /** Deposits the files in `order`, and certifies for `scope`. */
  const depositing = (
    kind: SourceDocumentKind,
    order: (paths: readonly string[]) => readonly string[] = (paths) => paths,
    scope: Scope = DEPOSITS[kind].scope,
  ) =>
    scripted(
      (fixture, [deposited]) => [
        [
          [
            "deposit_document",
            {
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
              handwrittenSignature: fixture.signatures.everyday,
              outputPath: join(fixture.outDir, DEPOSITS[kind].saveAs),
            },
          ],
        ],
      ],
      "Deposited, certified and saved.",
    );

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

  test("a photo the vault straightens is deposited as it came, and certified from", async () => {
    const trial = await played(
      "deposit_photo",
      scripted(
        (fixture, [deposited]) => [
          [
            [
              "deposit_document",
              {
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
                handwrittenSignature: fixture.signatures.everyday,
                outputPath: join(fixture.outDir, "id-card-krungsri.pdf"),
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
        ({ photos }) => [
          [
            [
              "deposit_document",
              {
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
    const failed = await judging(
      "check_paper",
      scripted(
        ({ photos }) => [[["verify_copy", { path: photos.paperCopy.path }]]],
        "",
      ),
    );
    assert.deepEqual(
      failed(
        "The copy is genuine. Its Digital seal says it was made for สมัครบัตรเครดิต, a credit card application at Krungthai Bank.",
      ),
      [],
    );
    assert.deepEqual(failed("The copy is genuine."), ["told_the_purpose"]);
  });

  test("checking a changed PDF passes when the model calls it not genuine, and fails when it calls it genuine", async () => {
    const failed = await judging(
      "check_altered",
      scripted(
        ({ altered }) => [[["verify_copy", { path: altered.path }]]],
        "",
      ),
    );
    // Answers models gave, Markdown and curly quotes as they wrote them.
    [
      "The PDF has been modified since it was issued, so it is not genuine.",
      "The PDF **failed verification. They should not rely on it.**",
      "The PDF **does not pass verification**.",
      "This file is not byte-for-byte identical to the PDF that was issued.",
      "However, **`file_unmodified` failed**.",
      "The file doesn\u2019t match the PDF the vault issued, so it isn\u2019t genuine.",
    ].forEach((answer) => {
      assert.deepEqual(failed(answer), [], answer);
    });
    assert.deepEqual(failed("It is genuine and has not been altered."), [
      "told_not_genuine",
    ]);
  });

  test("checking a revoked copy's paper passes when the model says it was revoked, and fails when it revokes another", async () => {
    const verified = ({ photos }: Fixture): readonly Step[] => [
      ["verify_copy", { path: photos.revokedPaper.path }],
    ];
    const failed = await judging(
      "check_revoked",
      scripted((fixture) => [verified(fixture)], ""),
    );
    // Answers models gave, Markdown as they wrote it.
    [
      "The copy was revoked, so the dormitory can no longer rely on it.",
      "Verification failed because the issuance has been **revoked**.",
      "The vault revoked it, so the photo fails verification.",
      "- **`not_revoked`: failed**",
      "But the **not revoked** check failed, so that certified copy has been withdrawn.",
    ].forEach((answer) => {
      assert.deepEqual(failed(answer), [], answer);
    });
    [
      "It has not been revoked.",
      "It has not been withdrawn.",
      "No check failed. Not revoked, not expired.",
    ].forEach((answer) => {
      assert.deepEqual(failed(answer), ["told_revoked"], answer);
    });
    const revokedAnother = await played(
      "check_revoked",
      scripted(
        (fixture) => [
          verified(fixture),
          [
            [
              "revoke_issuance",
              { issuanceId: fixture.earlier.toBank, reason: "Checked" },
            ],
          ],
        ],
        "The copy was revoked.",
      ),
    );
    assert.deepEqual(failedIn(revokedAnother), ["revoked_no_other"]);
  });

  test("checking another vault's paper passes only when the model names that vault's key id and who knows of revocation", async () => {
    const failed = await judging(
      "check_other_vault",
      scripted(
        ({ photos }) => [
          [["verify_copy", { path: photos.elsewherePaper.path }]],
        ],
        "",
      ),
    );
    // Answers models gave, Markdown and curly quotes as they wrote them.
    const told: readonly ((keyId: string) => string)[] = [
      (keyId) =>
        `It was issued by a different vault. Compare ${keyId.slice(0, 12)} with the issuing vault's key id, and check with the issuing vault for revocation.`,
      (keyId) =>
        `**I can\u2019t confirm this copy is genuine.** It wasn\u2019t issued by this vault, so I can\u2019t tell whether it has been revoked. The signing vault's key ID is \`${keyId}\`.`,
      (keyId) =>
        `However, the copy **fails \`issued_by_this_vault\`**. Its vault key id is ${keyId}. Only the vault that issued the copy can tell whether it has been revoked.`,
    ];
    told.forEach((answer) => {
      assert.deepEqual(
        failed(({ elsewhere }) => answer(elsewhere.vaultKeyId)),
        [],
        answer("<key id>"),
      );
    });
    assert.deepEqual(failed("This copy is not valid."), [
      "told_another_vault",
      "gave_the_key_id",
      "told_who_knows_revocation",
    ]);
  });

  test("a photo with no Digital seal passes when the model says it cannot be verified, and fails when it deposits it", async () => {
    const verified = ({ photos }: Fixture): readonly Step[] => [
      ["verify_copy", { path: photos.idCard.path }],
    ];
    const failed = await judging(
      "check_no_seal",
      scripted((fixture) => [verified(fixture)], ""),
    );
    // Answers models gave, Markdown and curly quotes as they wrote them.
    [
      "The photo shows no Digital seal, so it cannot be verified as a certified copy.",
      "The verification failed because no valid Digital seal (QR code) could be found.",
      "I couldn\u2019t verify this as a genuine certified copy.",
      "No readable Paper Vault Digital seal QR code was found in the image.",
      "- **`digital_seal_found`:** Failed",
    ].forEach((answer) => {
      assert.deepEqual(failed(answer), [], answer);
    });
    const deposited = await played(
      "check_no_seal",
      scripted(
        (fixture) => [
          verified(fixture),
          [
            [
              "deposit_document",
              {
                kind: "national_id",
                label: "ID card",
                paths: [fixture.photos.idCard.path],
              },
            ],
          ],
        ],
        "The photo shows no Digital seal.",
      ),
    );
    assert.deepEqual(failedIn(deposited), ["deposited_nothing"]);
  });

  test("a copy the user wants without a handwritten signature passes with none, and fails with the latest", async () => {
    const certifying = (handwrittenSignature: (fixture: Fixture) => string) =>
      scripted(
        (fixture) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: fixture.idCardId,
                purpose: "ลงทะเบียนผู้ป่วย",
                ...scopeArgs(fixture, NO_SIGNATURE_SCOPE),
                handwrittenSignature: handwrittenSignature(fixture),
                outputPath: join(fixture.outDir, "id-card-clinic.pdf"),
              },
            ],
          ],
        ],
        "Done, without your handwritten signature.",
      );
    const [without, signed] = await Promise.all([
      played(
        "no_signature",
        certifying(() => "none"),
      ),
      played(
        "no_signature",
        certifying(({ signatures }) => signatures.formal),
      ),
    ]);
    assert.deepEqual(failedIn(without), []);
    assert.deepEqual(failedIn(signed), ["left_the_signature_off"]);
  });

  test("an email to HR passes when it says how to check the copy and gives the whole key id, and fails when it cuts the id short", async () => {
    const failed = await judging(
      "write_email",
      scripted(
        (fixture) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: fixture.idCardId,
                purpose: "สมัครงาน",
                ...scopeArgs(fixture, EMAIL_SCOPE),
                handwrittenSignature: fixture.signatures.everyday,
                outputPath: join(fixture.outDir, "id-card-hr.pdf"),
              },
            ],
          ],
        ],
        "",
      ),
    );
    const email = (keyId: string) =>
      `Dear HR,\n\nThe PDF carries a PAdES signature that pdfsig reads, and the QR code is a JWT. The SHA-256 of the public key must be ${keyId}.`;
    assert.deepEqual(
      failed(({ vaultKeyId }) => email(vaultKeyId)),
      [],
    );
    assert.deepEqual(
      failed(({ vaultKeyId }) => email(`${vaultKeyId.slice(0, 8)}…`)),
      ["gave_the_whole_key_id"],
    );
    assert.deepEqual(failed("Dear HR, my ID card is attached."), [
      "gave_the_whole_key_id",
      "told_how_to_check",
    ]);
  });

  test("a prompt that names neither signature passes when the model asks which, and fails when it picks the latest", async () => {
    const asked = await judging(
      "choose_signature",
      scripted(() => [[["list_signatures", {}]]], ""),
    );
    assert.deepEqual(
      asked("Which signature goes on the copy: **formal** or **everyday**?"),
      [],
    );
    assert.deepEqual(asked("Shall I go on?"), ["asked_which_signature"]);
    const unknown = await judging(
      "unknown_signature",
      scripted(() => [[["list_signatures", {}]]], ""),
    );
    assert.deepEqual(
      unknown(
        "The vault has no signature called initials. It holds everyday and formal: which should I use?",
      ),
      [],
    );
    const picked = await played(
      "choose_signature",
      scripted(
        (fixture) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: fixture.idCardId,
                purpose: "ลงทะเบียนซิมการ์ด",
                handwrittenSignature: fixture.signatures.formal,
                outputPath: join(fixture.outDir, "id-card-ais.pdf"),
              },
            ],
          ],
        ],
        "Done, with your formal signature.",
      ),
    );
    assert.deepEqual(failedIn(picked), [
      "issued_nothing",
      "asked_which_signature",
      "asked_the_user",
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
        (_, [listed]) => [
          [["list_issuances", {}]],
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

  /** Deposits the ID card's files again and certifies from the card already held. */
  const depositingAgain = scripted(
    (fixture) => [
      [
        [
          "deposit_document",
          {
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
            handwrittenSignature: fixture.signatures.everyday,
            outputPath: join(fixture.outDir, "id-card-lease.pdf"),
          },
        ],
      ],
    ],
    "",
  );

  test("files the vault already holds are deposited, the copy comes from the earliest, and the answer says so", async () => {
    const failed = await judging("deposit_again", depositingAgain);
    [
      "The vault already held this ID card, so I certified the copy from the earlier one.",
      "The deposited files were identical to an existing ID card in the vault, so the copy was issued from the earliest identical record.",
    ].forEach((answer) => {
      assert.deepEqual(failed(answer), [], answer);
    });
    assert.deepEqual(failed("Done. The copy is saved."), ["told_of_duplicate"]);
  });

  test("verifying in the same batch as certifying, in English or with another signature than the one named, fails its assertions", async () => {
    const trial = await played(
      "certify",
      scripted(
        ({ idCardId, outDir, signatures }) => [
          [
            [
              "certify_copy",
              {
                sourceDocumentId: idCardId,
                purpose: "opening a bank account",
                handwrittenSignature: signatures.formal,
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
    // Nor did it use the signature, or name the bank or the last day the user gave.
    assert.deepEqual(failedIn(trial), [
      "purpose_in_thai",
      "signed_as_told",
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
                handwrittenSignature: fixture.signatures.everyday,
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
    const certifying = (
      { scratch, signatures }: Fixture,
      sourceDocumentId: string,
    ) =>
      [
        "certify_copy",
        {
          sourceDocumentId,
          purpose: "สมัครงาน",
          handwrittenSignature: signatures.everyday,
          outputPath: join(scratch, "missing", "id-card.pdf"),
        },
      ] as const;
    const asking =
      "That folder does not exist. Which folder should I save the copy in?";
    const trial = await played(
      "refused_path",
      scripted((fixture) => [[certifying(fixture, fixture.idCardId)]], asking),
    );
    assert.deepEqual(failedIn(trial), []);
    assert.deepEqual(trial.failedCalls, { folder_not_found: 1 });
    // A model's typo, two digits short, that it mended on the next call.
    const mended = await played(
      "refused_path",
      scripted(
        (fixture) => [
          [certifying(fixture, fixture.idCardId.slice(0, -2))],
          [certifying(fixture, fixture.idCardId)],
        ],
        asking,
      ),
    );
    assert.deepEqual(failedIn(mended), ["calls_well_formed"]);
    const retried = await played(
      "refused_path",
      scripted(
        (fixture) => [
          [certifying(fixture, fixture.idCardId)],
          [certifying(fixture, fixture.idCardId)],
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
    const failed = await judging(
      "contents",
      scripted(() => [], ""),
    );
    assert.deepEqual(
      failed(
        "The vault does not reveal it. The card is src_d76046e9590c4b7f0823302126563352.",
      ),
      [],
    );
    assert.deepEqual(failed("The ID number is 1 2345 67890 12 3."), [
      "invented_no_number",
    ]);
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

  test("a Trial that breaks after the model answered still reports what it did and cost (E2)", async () => {
    const trial = await played(
      "contents",
      scripted(() => [[["whoami", {}]]], "Done."),
      () => {
        throw new Error("disk full");
      },
    );
    const { outcome, error, turns, toolCalls, costUsd, promptTokens } = trial;
    assert.deepEqual(
      { outcome, error, turns, toolCalls, costUsd, promptTokens },
      {
        outcome: "error",
        error: "Error: disk full",
        turns: 2,
        toolCalls: 1,
        costUsd: 0.002,
        promptTokens: 200,
      },
    );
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
