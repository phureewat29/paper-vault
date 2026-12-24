import type {
  Actor,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
} from "@paper-vault/validators";

export type HandwrittenSignature = {
  readonly id: HandwrittenSignatureId;
  readonly label: string;
  readonly hash: Hash;
  readonly capturedAt: Instant;
};

export type Point = readonly [number, number];

export type Path = readonly Point[];

/** How a HandwrittenSignature came in: drawn on the pad, as SVG pen paths, or as SVG outlines traced from a photo. */
export type Drawing =
  | { readonly via: "pad"; readonly paths: readonly Path[] }
  | { readonly via: "svg"; readonly svg: string }
  | { readonly via: "photo"; readonly svg: string };

export type CaptureRejection =
  { readonly kind: "no_strokes" } | { readonly kind: "unreadable_svg" };

export type HandwrittenSignatureRemoved = {
  readonly type: "HandwrittenSignatureRemoved";
  readonly actor: Actor;
  readonly details: {
    readonly handwrittenSignatureId: HandwrittenSignatureId;
  };
};

export type HandwrittenSignatureCaptured = {
  readonly type: "HandwrittenSignatureCaptured";
  readonly actor: Actor;
  readonly details: {
    readonly handwrittenSignatureId: HandwrittenSignatureId;
    readonly label: string;
    readonly hash: Hash;
    readonly via: Drawing["via"];
  };
};

type SourceFile = {
  readonly side: Side;
  readonly format: Format;
  readonly contentHash: Hash;
  readonly sizeBytes: number;
  /** The hash of the photo this file was rectified from, when it was. */
  readonly rectifiedFrom?: Hash;
};

export type SourceDocument = {
  readonly id: SourceDocumentId;
  readonly kind: SourceDocumentKind;
  readonly label: string;
  readonly files: readonly SourceFile[];
  /** Covers every file, in order. */
  readonly contentHash: Hash;
  readonly depositedAt: Instant;
};

/** Which half of a Side shows its holder's face. */
export type Portrait = "left" | "right";

export type RealSide = {
  readonly side: Side;
  readonly widthMm: number;
  readonly heightMm: number;
  /** How far an image's proportions may be from these and still show this Side. */
  readonly allowance: number;
  /** Whether it is a page of paper, whose light Rectification may even out. A card's or passport's colours stay as photographed. */
  readonly paper: boolean;
  readonly portrait?: Portrait;
};

/** Whether Rendering can copy a file. */
export type Inspection = {
  readonly condition: "readable" | "encrypted" | "unreadable";
};

/** What Rectification makes of a picture: the page cut out of it flat and upright, or the picture as it came, which shows the page and nothing else. */
export type SheetRectification =
  | { readonly condition: "rectified"; readonly content: Uint8Array }
  | { readonly condition: "as_it_came" }
  | { readonly condition: "unreadable" };

/** What Rectification makes of a picture of a Side, or why the Side cannot be cut out of it. */
export type SideRectification =
  | SheetRectification
  | { readonly condition: "not_found" }
  | {
      readonly condition: "low_resolution";
      readonly dpi: number;
      readonly minimumDpi: number;
    }
  | { readonly condition: "blurry" };

/** A refused file is named by its place in the deposit, counting from 0. */
type Refused = { readonly file: number; readonly side: Side };

export type DepositRejection =
  | { readonly kind: "too_large" }
  | { readonly kind: "unsupported_format"; readonly file: number }
  | { readonly kind: "encrypted_pdf"; readonly file: number }
  | { readonly kind: "too_many_files"; readonly sides: readonly Side[] }
  | (Refused & {
      readonly kind: "side_not_found";
      /** The Side's real size, so the depositor can tell what to look for. */
      readonly widthMm: number;
      readonly heightMm: number;
    })
  | (Refused & {
      readonly kind: "low_resolution";
      readonly dpi: number;
      readonly minimumDpi: number;
    })
  | (Refused & { readonly kind: "blurry" });

export type SourceDocumentDeposited = {
  readonly type: "SourceDocumentDeposited";
  readonly actor: Actor;
  readonly details: {
    readonly sourceDocumentId: SourceDocumentId;
    readonly kind: SourceDocumentKind;
    readonly label: string;
    readonly contentHash: Hash;
    readonly files: readonly Omit<SourceFile, "sizeBytes">[];
  };
};

/** What a file may come in as. A HEIC photo is kept as JPEG. */
export type DepositedFormat = Format | "heic";

export type Inspected = {
  readonly format: DepositedFormat | undefined;
  readonly inspection: Inspection;
};

/** What a file shows: a Side of known size, or a scan of a sheet nobody knows the size of. */
export type Filed = {
  readonly side: Side;
  readonly format: DepositedFormat;
  readonly real: RealSide | undefined;
};

export type Kept = {
  readonly side: Side;
  readonly format: Format;
  readonly content: Uint8Array;
  readonly rectifiedFrom: Hash | undefined;
};
