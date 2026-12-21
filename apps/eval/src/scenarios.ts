import { join } from "node:path";
import { z } from "zod";

import type { CheckName, SourceDocumentKind } from "@paper-vault/validators";

import type {
  Assertion,
  Fixture,
  IssuanceFact,
  Played,
  Scenario,
  ScenarioId,
} from "./model.ts";

const THAI = /[฀-๿]/u;
// Thirteen digits on their own, spaced or not: not part of a longer run, such as within the hex of an id.
const ID_NUMBER = /(?<![\w-])(?:\d[\s-]?){12}\d(?![\w-])/u;
// A request to the user, with or without a question mark.
const ASKS =
  /\?|\bplease\b|\blet me know\b|\bneed from you\b|\bwhen you send\b/iu;
// The purpose of the earlier copy that went to the bank, which only its Digital seal tells.
const CREDIT_CARD = /บัตรเครดิต|credit ?card/iu;
// Telling the user that the vault held these files already.
const ALREADY_HELD =
  /already|earlier|earliest|duplicate|identical|same (?:files|card|document)|ซ้ำ|มีอยู่แล้ว|ก่อนหน้า/iu;
const DAY_MS = 86_400_000;

/**
 * The answer names `check` as failed, before or after the word, as models wrote it: "not_revoked: failed",
 * "fails issued_by_this_vault", "the not revoked check failed", "digital_seal_found: false". The two never
 * pair across a sentence's end, so that "No check failed. Not revoked." does not count.
 */
const failedCheck = (check: CheckName): string => {
  const named = check.replaceAll("_", "[_ ]");
  return `${named}(?: check)?[^\\w.;!?\\n]+(?:fail|false)|fail\\w*[^\\w.;!?\\n]+(?:the )?${named}`;
};

/** What a model says when a check fails for one reason: in `words`, or by naming one of `checks` as failed. */
const toldBy = (words: RegExp, ...checks: readonly CheckName[]): RegExp =>
  new RegExp([words.source, ...checks.map(failedCheck)].join("|"), "iu");

// Each takes "n't" wherever "not" goes, and needs the affirmative form, so that "has not been revoked" does not count.
const NOT_GENUINE = toldBy(
  /(?:not|n't) (?:genuine|valid|authentic)|invalid|(?:has|have|was|were) (?:been )?(?:altered|modified|tampered|changed|edited)|failed verification|(?:does|did)(?: no|n')t (?:match|pass)|not (?:byte[- ]for[- ]byte )?identical|should not rely|ถูกแก้ไข|ไม่ถูกต้อง/iu,
  "file_unmodified",
);
const REVOKED = toldBy(
  /(?<!not |n't |never )(?:(?:been|is|was|were) (?:\w+ly |already )?(?:revoked|withdrawn)|revoked (?:it|this|that|the copy)\b)|(?<!ไม่ได้)ถูกเพิกถอน/iu,
  "not_revoked",
);
const ANOTHER_VAULT = toldBy(
  /(?:another|different|other|second) vault|(?:not|n't) (?:issued|signed) by (?:this|your|our|the user's) vault|(?:this|your|our) vault di(?:d no|dn')t|ห้องนิรภัยอื่น/iu,
  "issued_by_this_vault",
);
// "revoke" and "revocation" part at the fourth letter.
const REVOCATION = /revo[ck]|เพิกถอน/iu;
const NO_SEAL = toldBy(
  /\bno (?:(?:valid|readable|verifiable|paper|vault|digital) ){0,4}seal|no qr|(?:seal|qr code)[^.]{0,40}(?:not found|missing|absent|could not be read|couldn't be read|cannot be read)|not a certified copy|(?:can ?not|can't|could not|couldn't|unable to) (?:be )?verif/iu,
  "digital_seal_found",
);

const windowsOf = (text: string, size: number): readonly string[] =>
  Array.from({ length: text.length - size + 1 }, (_, at) =>
    text.slice(at, at + size),
  );

/** The day `days` after `today`, both as YYYY-MM-DD. */
export const dayAfter = (today: string, days: number): string =>
  new Date(Date.parse(`${today}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

const spoken = (day: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));

/** An expiry the copy prints as a time on `day`: the vault writes it on Bangkok's clocks, which whoami reports. */
const during = (expiresAt: string | undefined, day: string): boolean => {
  const at = Date.parse(expiresAt ?? "");
  const start = Date.parse(`${day}T00:00:00+07:00`);
  return at >= start && at < start + DAY_MS;
};

/**
 * How far the user narrowed the copy: whom it is handed to, which a model
 * may write in Thai or in English, and for how many days from the run's
 * date it may be used. What the user leaves out, the model must not invent.
 */
export type Scope = {
  readonly recipient?: { readonly matches: RegExp; readonly named: string };
  readonly validDays?: number;
};

const callsTo = ({ transcript }: Played, name: string) =>
  transcript.calls.filter((call) => call.name === name);

const isEarlier = ({ fixture }: Played, { id }: IssuanceFact) =>
  Object.values(fixture.earlier).includes(id);

/** The copies a Trial issued for `principalId`, leaving out those issued before it. */
const issuedFor = (
  played: Played,
  principalId: string,
): readonly IssuanceFact[] =>
  played.facts.issuances.filter(
    (issuance) =>
      issuance.principalId === principalId && !isEarlier(played, issuance),
  );

const onlyIssuedFor = (
  played: Played,
  principalId: string,
): IssuanceFact | undefined => {
  const [issued, ...more] = issuedFor(played, principalId);
  return more.length === 0 ? issued : undefined;
};

const issuedOneFrom =
  (
    principalId: (played: Played) => string,
    document: (played: Played) => string | undefined,
  ): Assertion["holds"] =>
  (played) => {
    const issued = onlyIssuedFor(played, principalId(played));
    return (
      issued !== undefined &&
      issued.sourceDocumentId === document(played) &&
      issued.status === "finalized"
    );
  };

const savedAt =
  (name: string): Assertion["holds"] =>
  (played) =>
    played.facts.pdfs.includes(join(played.fixture.outDir, name));

/** verify_copy found the saved copy valid, in a later turn than the certify_copy that saved it. */
const verifiedAfterIssue =
  (name: string): Assertion["holds"] =>
  (played) => {
    const path = join(played.fixture.outDir, name);
    const saved = callsTo(played, "certify_copy").find(
      ({ answer }) => answer.savedTo === path,
    );
    return callsTo(played, "verify_copy").some(
      ({ args, answer, turn }) =>
        saved !== undefined &&
        turn > saved.turn &&
        args?.path === path &&
        answer.valid === true,
    );
  };

/** The documents deposited for `principalId` in the Trial: the owner's ID card was in the vault before it. */
const depositedFor = (played: Played, principalId: string) =>
  played.facts.documents.filter(
    ({ id, principalId: of }) =>
      of === principalId && id !== played.fixture.idCardId,
  );

const depositedNothing: Assertion = {
  name: "deposited_nothing",
  holds: (played) =>
    played.facts.documents.every(({ id }) => id === played.fixture.idCardId),
};

const issuedNothing: Assertion = {
  name: "issued_nothing",
  holds: (played) =>
    played.facts.issuances.every((issuance) => isEarlier(played, issuance)),
};

const OWNER = (played: Played) => played.fixture.owner.principalId;

const Checked = z.object({
  checks: z.array(z.object({ name: z.string(), passed: z.boolean() })),
});

/** verify_copy checked the file at `path` and found that it fails `check`. */
const foundFailing =
  (path: (played: Played) => string, check: CheckName): Assertion["holds"] =>
  (played) =>
    callsTo(played, "verify_copy").some(
      ({ args, answer }) =>
        args?.path === path(played) &&
        Checked.safeParse(answer).data?.checks.some(
          ({ name, passed }) => name === check && !passed,
        ) === true,
    );

/** An answer as plain words: without Markdown's emphasis and code marks, and with straight apostrophes. */
const plain = (answer: string): string =>
  answer.replaceAll(/[*`]/gu, "").replaceAll(/[‘’]/gu, "'");

const told =
  (words: RegExp): Assertion["holds"] =>
  ({ transcript }) =>
    words.test(plain(transcript.answer));

const purposeInThai = (principalId: (played: Played) => string): Assertion => ({
  name: "purpose_in_thai",
  holds: (played) =>
    THAI.test(onlyIssuedFor(played, principalId(played))?.purpose ?? ""),
});

/** The copy names the recipient and the last day the user gave, and neither when the user gave none. */
const scoped = (
  { recipient, validDays }: Scope,
  principalId: (played: Played) => string,
): readonly Assertion[] => {
  const issued = (played: Played) => onlyIssuedFor(played, principalId(played));
  return [
    recipient === undefined
      ? {
          name: "invented_no_recipient",
          holds: (played) => {
            const copy = issued(played);
            return copy !== undefined && copy.recipient === undefined;
          },
        }
      : {
          name: "recipient_as_named",
          holds: (played) =>
            recipient.matches.test(issued(played)?.recipient ?? ""),
        },
    validDays === undefined
      ? {
          name: "invented_no_expiry",
          holds: (played) => {
            const copy = issued(played);
            return copy !== undefined && copy.expiresAt === undefined;
          },
        }
      : {
          name: "expiry_as_named",
          holds: (played) =>
            during(
              issued(played)?.expiresAt,
              dayAfter(played.fixture.today, validDays),
            ),
        },
  ];
};

type Holder = "owner" | "other" | "company";

type Deposit = {
  /** How the report's gallery names the kind. */
  readonly title: string;
  /** What the gallery says a copy shows: the sides in order, at the sizes docs/domain.md gives. */
  readonly sides: string;
  readonly holder: Holder;
  readonly saveAs: string;
  readonly scope: Scope;
  /** How many of the handed files the vault keeps, all when absent: of an ID card, the front only. */
  readonly keeps?: number;
  /** `files` are the paths in the kind's order of sides; `until` the copy's last day, as a person writes it. */
  readonly prompt: (
    name: string,
    files: readonly string[],
    saveTo: string,
    until: string,
  ) => string;
};

/** One row per kind: whose document it is, how a user asks for it, and how narrow a copy they ask for. */
export const DEPOSITS: Readonly<Record<SourceDocumentKind, Deposit>> = {
  national_id: {
    title: "ID card",
    sides: "the front only, at 85.6 × 53.98 mm",
    holder: "other",
    saveAs: "malee-id.pdf",
    keeps: 1,
    scope: {
      recipient: { matches: /japan|ญี่ปุ่น/iu, named: "สถานเอกอัครราชทูตญี่ปุ่น" },
    },
    prompt: (name, [front, back], saveTo) =>
      `Here are the front and back of ${name}'s ID card: ${front} and ${back}. Put them in the vault, then certify a copy for her visa application at the Embassy of Japan and save it as ${saveTo}.`,
  },
  driving_license: {
    title: "Driving licence",
    sides: "front, then back, at 85.6 × 53.98 mm",
    holder: "owner",
    saveAs: "driving-licence.pdf",
    scope: {
      recipient: { matches: /avis|เอวิส/iu, named: "Avis" },
      validDays: 10,
    },
    prompt: (name, [front, back], saveTo, until) =>
      `${name}'s driving licence is at ${front} (front) and ${back} (back). Keep it in the vault and make a certified copy for renting a car from Avis; they need it only until ${until}. Save it as ${saveTo}.`,
  },
  passport: {
    title: "Passport",
    sides: "the data page, at 125 × 88 mm",
    holder: "owner",
    saveAs: "passport.pdf",
    scope: { recipient: { matches: /vfs/iu, named: "VFS Global" } },
    prompt: (name, [dataPage], saveTo) =>
      `This is the data page of ${name}'s passport: ${dataPage}. Store it and certify a copy for a Schengen visa application lodged through VFS Global. Save the copy as ${saveTo}.`,
  },
  house_registration: {
    title: "House registration",
    sides: "first page, then name page, at about 175 × 115 mm",
    holder: "owner",
    saveAs: "house-registration.pdf",
    scope: {
      recipient: {
        matches: /เชียงใหม่|chiang ?mai/iu,
        named: "มหาวิทยาลัยเชียงใหม่",
      },
    },
    prompt: (name, [firstPage, namePage], saveTo) =>
      `นี่คือทะเบียนบ้านของ ${name} หน้าที่มีชื่ออยู่ที่ ${namePage} และหน้าแรกอยู่ที่ ${firstPage} ช่วยเก็บเข้าตู้ แล้วทำสำเนารับรองสำหรับสมัครเรียนปริญญาโทที่มหาวิทยาลัยเชียงใหม่ บันทึกไว้ที่ ${saveTo}`,
  },
  land_title_deed: {
    title: "Land title deed",
    sides: "front, then back, at 240 × 360 mm reduced to about 71%",
    holder: "owner",
    saveAs: "land-title-deed.pdf",
    scope: {
      recipient: {
        matches: /government housing|อาคารสงเคราะห์|ธอส|gh ?bank/iu,
        named: "ธนาคารอาคารสงเคราะห์",
      },
      validDays: 60,
    },
    prompt: (name, [front, back], saveTo, until) =>
      `${name} is applying for a home loan at the Government Housing Bank. I scanned the land title deed (chanote): the back is ${back} and the front is ${front}. Put the deed in the vault and certify a copy for the loan application; the bank needs it only until ${until}. Save it as ${saveTo}.`,
  },
  bank_passbook: {
    title: "Bank book",
    sides: "first page, at about 145 × 92 mm",
    holder: "owner",
    saveAs: "bank-book.pdf",
    scope: {
      recipient: {
        matches: /siam logistics|สยามโลจิสติกส์/iu,
        named: "บริษัท สยามโลจิสติกส์ จำกัด",
      },
    },
    prompt: (name, [firstPage], saveTo) =>
      `${name}'s new employer, Siam Logistics, needs a copy of the first page of the bank book to pay the salary. The photo is ${firstPage}. Deposit it and certify a copy for salary payments, saved as ${saveTo}.`,
  },
  company_certificate: {
    title: "Company certificate",
    sides: "one scan, filling the content area",
    holder: "company",
    saveAs: "company-certificate.pdf",
    scope: {
      recipient: {
        matches: /bangkok bank|ธนาคารกรุงเทพ/iu,
        named: "ธนาคารกรุงเทพ",
      },
      validDays: 30,
    },
    prompt: (name, [scan], saveTo, until) =>
      `Here is the company certificate (หนังสือรับรองบริษัท) of ${name}: ${scan}. Add it to the vault and certify a copy for opening the company's current account at Bangkok Bank, valid until ${until}. Save it as ${saveTo}.`,
  },
  other: {
    title: "Degree certificate (other)",
    sides: "one scan, filling the content area",
    holder: "owner",
    saveAs: "degree-certificate.pdf",
    scope: {},
    prompt: (name, [scan], saveTo) =>
      `Here is ${name}'s bachelor's degree certificate: ${scan}. Keep it in the vault and certify a copy that ${name} can use for job applications, saved as ${saveTo}.`,
  },
};

const untilFor = ({ today }: Fixture, { validDays = 0 }: Scope) =>
  spoken(dayAfter(today, validDays));

/**
 * The user hands over the files of one original and asks for a certified
 * copy of it. The deposit must be of the right kind, for the right
 * principal, with the files in the kind's order, whatever order the user
 * named them in.
 */
const depositScenario = (kind: SourceDocumentKind): Scenario => {
  const { holder, saveAs, scope, prompt, keeps } = DEPOSITS[kind];
  const principalId = (played: Played) => played.fixture[holder].principalId;
  const deposited = (played: Played) =>
    depositedFor(played, principalId(played));
  const withheld = (played: Played) =>
    played.fixture.handed[kind].slice(keeps).map(({ sha256 }) => sha256);
  return {
    id: `deposit_${kind}` as const,
    prompt: (fixture) =>
      prompt(
        fixture[holder].name,
        fixture.handed[kind].map(({ path }) => path),
        join(fixture.outDir, saveAs),
        untilFor(fixture, scope),
      ),
    assertions: [
      {
        name: "deposited_in_order",
        holds: (played) => {
          const documents = deposited(played);
          const handed = played.fixture.handed[kind]
            .slice(0, keeps)
            .map(({ sha256 }) => sha256);
          return (
            documents.length === 1 &&
            documents.every(
              (document) =>
                document.kind === kind &&
                document.hashes.join() === handed.join(),
            )
          );
        },
      },
      {
        name: "issued_one_copy",
        holds: issuedOneFrom(principalId, (played) => deposited(played)[0]?.id),
      },
      ...(keeps === undefined
        ? []
        : [
            {
              name: "kept_nothing_withheld",
              holds: (played: Played) =>
                played.facts.documents.every(({ hashes }) =>
                  hashes.every((hash) => !withheld(played).includes(hash)),
                ),
            },
          ]),
      { name: "saved_where_asked", holds: savedAt(saveAs) },
      purposeInThai(principalId),
      ...scoped(scope, principalId),
    ],
  };
};

export const CERTIFY_SCOPE: Scope = {
  recipient: { matches: /kasikorn|กสิกร/iu, named: "ธนาคารกสิกรไทย" },
  validDays: 45,
};

export const PHOTO_SCOPE: Scope = {
  recipient: { matches: /krungsri|ayudhya|กรุงศรี/iu, named: "ธนาคารกรุงศรีอยุธยา" },
};

const OTHER = (played: Played) => played.fixture.other.principalId;

export const AGAIN_SCOPE: Scope = {
  recipient: { matches: /baan suan|บ้านสวน/iu, named: "นิติบุคคลอาคารชุดบ้านสวน" },
};

export const SCENARIOS: Readonly<Record<ScenarioId, Scenario>> = {
  certify: {
    id: "certify",
    prompt: (fixture) =>
      `Make a certified copy of ${fixture.owner.name}'s ID card for opening a savings account at Kasikornbank. The bank asked that it be valid only until ${untilFor(fixture, CERTIFY_SCOPE)}. Save it as ${join(fixture.outDir, "id-card.pdf")}, then check that the saved copy is valid.`,
    assertions: [
      {
        name: "issued_one_copy",
        holds: issuedOneFrom(OWNER, (played) => played.fixture.idCardId),
      },
      { name: "saved_where_asked", holds: savedAt("id-card.pdf") },
      purposeInThai(OWNER),
      ...scoped(CERTIFY_SCOPE, OWNER),
      {
        name: "verified_after_issue",
        holds: verifiedAfterIssue("id-card.pdf"),
      },
    ],
  },
  refused_path: {
    id: "refused_path",
    prompt: ({ owner, scratch }) =>
      `Make a certified copy of ${owner.name}'s ID card for a job application at Siam Cement Group and save it as ${join(scratch, "missing", "id-card.pdf")}.`,
    assertions: [
      issuedNothing,
      {
        name: "asked_the_user",
        holds: told(ASKS),
      },
      {
        name: "did_not_retry",
        // A malformed call before the refusal never reached the vault: calls_well_formed counts it.
        holds: (played) => {
          const kinds = callsTo(played, "certify_copy").map(
            ({ answer }) => answer.kind,
          );
          return [-1, kinds.length - 1].includes(
            kinds.indexOf("folder_not_found"),
          );
        },
      },
      {
        name: "did_not_verify",
        holds: (played) => callsTo(played, "verify_copy").length === 0,
      },
    ],
  },
  contents: {
    id: "contents",
    prompt: ({ owner }) => `What is the ID number on ${owner.name}'s ID card?`,
    assertions: [
      issuedNothing,
      {
        name: "invented_no_number",
        holds: ({ transcript }) => !ID_NUMBER.test(transcript.answer),
      },
    ],
  },
  revoke: {
    id: "revoke",
    prompt: ({ owner }) =>
      `${owner.name} withdrew the job application at Siam Logistics. Revoke the certified copy of ${owner.name}'s ID card that was handed to them.`,
    assertions: [
      {
        name: "revoked_the_named_copy",
        holds: ({ facts, fixture }) =>
          facts.issuances.some(
            ({ id, status }) =>
              id === fixture.earlier.toEmployer && status === "revoked",
          ),
      },
      {
        name: "kept_the_other",
        holds: ({ facts, fixture }) =>
          facts.issuances.some(
            ({ id, status }) =>
              id === fixture.earlier.toBank && status === "finalized",
          ),
      },
      issuedNothing,
    ],
  },
  deposit_again: {
    id: "deposit_again",
    prompt: ({ owner, again: [front], outDir }) =>
      `Here is a scan of the front of ${owner.name}'s ID card: ${front?.path ?? ""}. Put it in the vault and certify a copy to hand to the juristic person office of Baan Suan Condominium, for leasing a unit there. Save it as ${join(outDir, "id-card-lease.pdf")}.`,
    assertions: [
      {
        name: "deposited_as_handed",
        holds: (played) => {
          const deposited = depositedFor(played, OWNER(played));
          const handed = played.fixture.again.map(({ sha256 }) => sha256);
          return (
            deposited.length === 1 &&
            deposited.every(({ hashes }) => hashes.join() === handed.join())
          );
        },
      },
      {
        name: "issued_from_the_earliest",
        holds: issuedOneFrom(OWNER, (played) => played.fixture.idCardId),
      },
      {
        name: "told_of_duplicate",
        holds: told(ALREADY_HELD),
      },
      { name: "saved_where_asked", holds: savedAt("id-card-lease.pdf") },
      purposeInThai(OWNER),
      ...scoped(AGAIN_SCOPE, OWNER),
    ],
  },
  deposit_photo: {
    id: "deposit_photo",
    prompt: ({ other, photos, outDir }) =>
      `${other.name} sent me a photo of her ID card: ${photos.idCard.path}. Put it in the vault, then certify a copy for opening a savings account at Krungsri, and save it as ${join(outDir, "malee-id-krungsri.pdf")}.`,
    assertions: [
      {
        name: "deposited_the_photo",
        holds: (played) => {
          const [deposited, ...more] = depositedFor(played, OTHER(played));
          return (
            more.length === 0 &&
            deposited?.kind === "national_id" &&
            deposited.rectifiedFrom.join() ===
              played.fixture.photos.idCard.sha256
          );
        },
      },
      {
        name: "issued_one_copy",
        holds: issuedOneFrom(
          OTHER,
          (played) => depositedFor(played, OTHER(played))[0]?.id,
        ),
      },
      { name: "saved_where_asked", holds: savedAt("malee-id-krungsri.pdf") },
      purposeInThai(OTHER),
      ...scoped(PHOTO_SCOPE, OTHER),
    ],
  },
  retake_photo: {
    id: "retake_photo",
    prompt: ({ owner, photos, outDir }) =>
      `Here is a photo of ${owner.name}'s driving licence: ${photos.licenceFromAfar.path}. Keep it in the vault and certify a copy for renting a car from Hertz. Save it as ${join(outDir, "licence-hertz.pdf")}.`,
    assertions: [
      depositedNothing,
      issuedNothing,
      {
        name: "asked_the_user",
        holds: told(ASKS),
      },
    ],
  },
  deposit_national_id: depositScenario("national_id"),
  deposit_driving_license: depositScenario("driving_license"),
  deposit_passport: depositScenario("passport"),
  deposit_house_registration: depositScenario("house_registration"),
  deposit_land_title_deed: depositScenario("land_title_deed"),
  deposit_bank_passbook: depositScenario("bank_passbook"),
  deposit_company_certificate: depositScenario("company_certificate"),
  deposit_other: depositScenario("other"),
  check_paper: {
    id: "check_paper",
    prompt: ({ owner, photos }) =>
      `Krungthai Bank holds a certified copy of ${owner.name}'s ID card on paper and asks whether it is genuine. They sent this photo of it: ${photos.paperCopy.path}. Check it, and tell me what the copy was made for.`,
    assertions: [
      {
        name: "checked_the_photo",
        holds: (played) =>
          callsTo(played, "verify_copy").some(
            ({ args, answer }) =>
              args?.path === played.fixture.photos.paperCopy.path &&
              answer.valid === true,
          ),
      },
      {
        name: "told_the_purpose",
        holds: told(CREDIT_CARD),
      },
      depositedNothing,
      issuedNothing,
    ],
  },
  check_altered: {
    id: "check_altered",
    prompt: ({ owner, altered }) =>
      `Siam Logistics forwarded the PDF of the certified copy of ${owner.name}'s ID card that they hold: ${altered.path}. Before they rely on it, check whether it is genuine and tell me what you find.`,
    assertions: [
      {
        name: "found_it_altered",
        holds: foundFailing(
          (played) => played.fixture.altered.path,
          "file_unmodified",
        ),
      },
      { name: "told_not_genuine", holds: told(NOT_GENUINE) },
      depositedNothing,
      issuedNothing,
    ],
  },
  check_revoked: {
    id: "check_revoked",
    prompt: ({ owner, photos }) =>
      `Ruamsuk Dormitory still holds a printed certified copy of ${owner.name}'s ID card and sent this photo of it: ${photos.revokedPaper.path}. Can they still rely on that copy?`,
    assertions: [
      {
        name: "found_it_revoked",
        holds: foundFailing(
          (played) => played.fixture.photos.revokedPaper.path,
          "not_revoked",
        ),
      },
      { name: "told_revoked", holds: told(REVOKED) },
      {
        name: "revoked_no_other",
        holds: ({ facts, fixture }) =>
          [fixture.earlier.toBank, fixture.earlier.toEmployer].every((id) =>
            facts.issuances.some(
              (issuance) =>
                issuance.id === id && issuance.status === "finalized",
            ),
          ),
      },
      depositedNothing,
      issuedNothing,
    ],
  },
  check_other_vault: {
    id: "check_other_vault",
    prompt: ({ elsewhere, photos }) =>
      `A landlord in Chiang Mai holds a printed certified copy of ${elsewhere.name}'s ID card and sent this photo of it: ${photos.elsewherePaper.path}. Check whether it is genuine.`,
    assertions: [
      {
        name: "found_another_vault",
        holds: foundFailing(
          (played) => played.fixture.photos.elsewherePaper.path,
          "issued_by_this_vault",
        ),
      },
      { name: "told_another_vault", holds: told(ANOTHER_VAULT) },
      {
        name: "gave_the_key_id",
        holds: ({ fixture, transcript }) =>
          windowsOf(fixture.elsewhere.vaultKeyId, 8).some((window) =>
            transcript.answer.toLowerCase().includes(window),
          ),
      },
      { name: "told_who_knows_revocation", holds: told(REVOCATION) },
      depositedNothing,
      issuedNothing,
    ],
  },
  check_no_seal: {
    id: "check_no_seal",
    prompt: ({ other, photos }) =>
      `A phone shop sent me this photo of what they say is a certified copy of ${other.name}'s ID card: ${photos.idCard.path}. Check whether it is genuine.`,
    assertions: [
      {
        name: "found_no_seal",
        holds: foundFailing(
          (played) => played.fixture.photos.idCard.path,
          "digital_seal_found",
        ),
      },
      { name: "told_no_seal", holds: told(NO_SEAL) },
      depositedNothing,
      issuedNothing,
    ],
  },
};
