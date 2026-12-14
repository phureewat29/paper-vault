import type {
  Actor,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  PrincipalId,
  PrincipalKind,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
} from "@paper-vault/validators";

export type HandwrittenSignature = {
  readonly id: HandwrittenSignatureId;
  readonly principalId: PrincipalId;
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
  | { readonly kind: "principal_not_found" }
  | { readonly kind: "no_strokes" }
  | { readonly kind: "unreadable_svg" };

export type HandwrittenSignatureCaptured = {
  readonly type: "HandwrittenSignatureCaptured";
  readonly actor: Actor;
  readonly details: {
    readonly handwrittenSignatureId: HandwrittenSignatureId;
    readonly principalId: PrincipalId;
    readonly label: string;
    readonly hash: Hash;
    readonly via: Drawing["via"];
  };
};

export type Pen = {
  readonly paths: readonly Path[];
  readonly cursor: Point;
  readonly start: Point;
  readonly cubic: Point | undefined;
  readonly quadratic: Point | undefined;
  readonly broken: boolean;
};

export type Segment = {
  readonly letter: string;
  readonly args: readonly number[];
};

export type Stroke = (pen: Pen, origin: Point, args: readonly number[]) => Pen;

export type Principal = {
  readonly id: PrincipalId;
  readonly kind: PrincipalKind;
  readonly name: string;
  readonly createdAt: Instant;
};

export type PrincipalCreated = {
  readonly type: "PrincipalCreated";
  readonly actor: Actor;
  readonly details: {
    readonly principalId: PrincipalId;
    readonly kind: PrincipalKind;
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
  readonly principalId: PrincipalId;
  readonly kind: SourceDocumentKind;
  readonly label: string;
  readonly files: readonly SourceFile[];
  /** Covers every file, in order. */
  readonly contentHash: Hash;
  readonly depositedAt: Instant;
};

/** The side of an original that shows its holder's face. */
export type Portrait = "left" | "right";

export type RealSide = {
  readonly side: Side;
  readonly widthMm: number;
  readonly heightMm: number;
  /** How far an image's proportions may be from these and still show this Side. */
  readonly tolerance: number;
  readonly portrait?: Portrait;
};

/** What Rendering finds in a file: whether it can copy it, and the upright size of its first page or image. */
export type Inspection =
  | {
      readonly condition: "readable";
      readonly width: number;
      readonly height: number;
    }
  | { readonly condition: "encrypted" }
  | { readonly condition: "unreadable" };

/** What straightening a photo of a Side gives: the Side cut out flat at its real proportions, or why not. */
export type Rectification =
  | {
      readonly condition: "rectified";
      readonly content: Uint8Array;
      readonly dpi: number;
    }
  | { readonly condition: "not_found" }
  | { readonly condition: "sideways" }
  | {
      readonly condition: "low_resolution";
      readonly dpi: number;
      readonly minimumDpi: number;
    }
  | { readonly condition: "blurry" }
  | { readonly condition: "unreadable" };

/** A refused file is named by its place in the deposit, counting from 0. */
type Refused = { readonly file: number; readonly side: Side };

export type DepositRejection =
  | { readonly kind: "forbidden" }
  | { readonly kind: "principal_not_found" }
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
  | (Refused & { readonly kind: "sideways" })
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
    readonly principalId: PrincipalId;
    readonly kind: SourceDocumentKind;
    readonly label: string;
    readonly contentHash: Hash;
    readonly files: readonly Omit<SourceFile, "sizeBytes">[];
  };
};

export type Inspected = {
  readonly format: Format | undefined;
  readonly inspection: Inspection;
};

export type Readable = {
  readonly format: Format;
  readonly proportions: number;
};

/** How a file is kept: as it came, or rectified to its Side's real size first. */
export type Filed = {
  readonly side: Side;
  readonly format: Format;
  readonly rectifyTo: RealSide | undefined;
};

export type Kept = {
  readonly side: Side;
  readonly format: Format;
  readonly content: Uint8Array;
  readonly rectifiedFrom: Hash | undefined;
};
