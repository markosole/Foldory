import type { PDFDocumentProxy } from "pdfjs-dist";

// Both the offline document viewer and Word parsing use the same local worker,
// fallback fonts, character maps and image codecs.
export async function openPdf(
  data: Uint8Array,
  { strict = false, signal }: { strict?: boolean; signal?: AbortSignal } = {},
): Promise<PDFDocumentProxy> {
  const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
  const { default: workerUrl } =
    await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  signal?.throwIfAborted();
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({
    data,
    useSystemFonts: true,
    stopAtErrors: strict,
    cMapUrl: "/pdfjs/cmaps/",
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
    iccUrl: "/pdfjs/iccs/",
  });
  const destroy = () => {
    void task.destroy().catch(() => {});
  };
  signal?.addEventListener("abort", destroy, { once: true });
  try {
    return await task.promise;
  } catch (error) {
    signal?.removeEventListener("abort", destroy);
    if (!signal?.aborted) await task.destroy();
    throw error;
  }
}
