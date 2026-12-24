/** The part of libheif that heic.ts calls: the package types only the build that cannot find its WebAssembly by itself. */
declare module "libheif-js/libheif-wasm/libheif-bundle.mjs" {
  type Handle = { readonly __handle: true };
  type Failure = { readonly code: unknown };
  type Channel = {
    readonly id: unknown;
    readonly width: number;
    readonly height: number;
    /** Bytes from one row to the next, padding included. */
    readonly stride: number;
    readonly data: Uint8Array;
  };
  type Libheif = {
    readonly heif_error_code: { readonly heif_error_Ok: unknown };
    readonly heif_colorspace: { readonly heif_colorspace_RGB: unknown };
    readonly heif_chroma: { readonly heif_chroma_interleaved_RGB: unknown };
    readonly heif_context_alloc: () => Handle;
    readonly heif_context_read_from_memory: (
      context: Handle,
      content: Uint8Array,
    ) => Failure;
    readonly heif_js_context_get_primary_image_handle: (
      context: Handle,
    ) => Handle | Failure;
    readonly heif_js_decode_image2: (
      image: Handle | Failure,
      colorspace: unknown,
      chroma: unknown,
    ) => Promise<{ readonly channels?: readonly Channel[] }>;
  };
  const instantiate: () => Libheif;
  export default instantiate;
}
