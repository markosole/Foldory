import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileWarning,
  LoaderCircle,
  Maximize,
  Minus,
  Plus,
  RotateCw,
  MoveHorizontal,
} from "lucide-react";
import { api } from "../api";
import { messageOf } from "../utils";
import { openPdf } from "../pdf";
import "./pdf-preview.css";

type Zoom = "page" | "width" | number;
const minZoom = 0.1,
  maxZoom = 8;

export default function PdfPreview({
  projectId,
  path,
  onError,
}: {
  projectId: string;
  path: string;
  onError: (message: string) => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const data = await api.readPdf(projectId, path);
      signal.throwIfAborted();
      const document = await openPdf(new Uint8Array(data), { signal });
      if (!document.numPages) throw new Error("This PDF has no pages.");
      if (!signal.aborted) setPdf(document);
    }
    void load().catch((reason) => {
      if (signal.aborted) return;
      if (reason?.name === "PasswordException")
        setError(
          "This PDF needs a password. Open it in your default PDF viewer.",
        );
      else if (reason?.name === "InvalidPDFException")
        setError("This PDF is damaged or incomplete.");
      else setError(messageOf(reason));
    });
    return () => controller.abort();
  }, [projectId, path, attempt]);
  return (
    <section
      className="document-editor pdf-preview"
      aria-label={"PDF preview for " + path}
    >
      {error ? (
        <div className="empty-state" role="alert">
          <FileWarning size={32} />
          <h3>Unable to preview PDF</h3>
          <p>{error}</p>
          <div className="media-preview-actions">
            <button
              className="button"
              onClick={() => {
                setPdf(undefined);
                setError("");
                setAttempt((n) => n + 1);
              }}
            >
              Retry PDF
            </button>
            <button
              className="button"
              onClick={() =>
                void api
                  .launchTool(projectId, "default", path)
                  .catch((e) => onError(messageOf(e)))
              }
            >
              <ExternalLink size={15} /> Open in default app
            </button>
          </div>
        </div>
      ) : pdf ? (
        <Viewer pdf={pdf} onError={setError} />
      ) : (
        <div className="workspace-loading" role="status">
          <LoaderCircle className="spin" size={18} /> Loading PDF…
        </div>
      )}
    </section>
  );
}

function Viewer({
  pdf,
  onError,
}: {
  pdf: PDFDocumentProxy;
  onError: (error: string) => void;
}) {
  const [number, setNumber] = useState(1);
  const [zoom, setZoom] = useState<Zoom>("page");
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [busy, setBusy] = useState(true);
  const surface = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const host = surface.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const host = surface.current!;
    host.scrollTo(0, 0);
    host.replaceChildren();
  }, [number, rotation]);
  useEffect(() => {
    if (!size.width || !size.height) return;
    const host = surface.current!;
    let active = true;
    let render: RenderTask | undefined;
    setBusy(true);
    async function draw() {
      const page = await pdf.getPage(number);
      if (!active) return;
      const turn = (page.rotate + rotation) % 360;
      const base = page.getViewport({ scale: 1, rotation: turn });
      const widthScale = size.width / base.width;
      const factor =
        typeof zoom === "number"
          ? zoom
          : zoom === "width"
            ? widthScale
            : Math.min(widthScale, size.height / base.height);
      const view = page.getViewport({ scale: factor, rotation: turn });
      if (!(
        view.width > 0 &&
        view.height > 0 &&
        Number.isFinite(view.width + view.height)
      ))
        throw new Error("Invalid page dimensions.");
      // Bound the backing bitmap even for poster-sized engineering drawings.
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        8192 / Math.max(view.width, view.height),
        Math.sqrt(16_000_000 / (view.width * view.height)),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(view.width * ratio));
      canvas.height = Math.max(1, Math.floor(view.height * ratio));
      canvas.style.width = Math.floor(view.width) + "px";
      canvas.style.height = Math.floor(view.height) + "px";
      canvas.setAttribute("role", "img");
      canvas.setAttribute(
        "aria-label",
        "PDF page " + number + " of " + pdf.numPages,
      );
      render = page.render({
        canvas,
        viewport: view,
        transform: [ratio, 0, 0, ratio, 0, 0],
      });
      try {
        await render.promise;
        if (!active) return;
        host.replaceChildren(canvas);
        setScale(factor);
        setBusy(false);
      } finally {
        page.cleanup();
      }
    }
    // Coalesce resize and zoom bursts. A cancelled render never replaces the visible page.
    const timer = setTimeout(
      () =>
        void draw().catch((e) => {
          if (active)
            onError("Could not render page " + number + ". " + messageOf(e));
        }),
      60,
    );
    return () => {
      active = false;
      clearTimeout(timer);
      render?.cancel();
    };
  }, [pdf, number, zoom, rotation, size, onError]);
  function move(next: number) {
    setNumber(Math.max(1, Math.min(pdf.numPages, next)));
  }
  function magnify(step: number) {
    setZoom((current) =>
      Math.min(
        maxZoom,
        Math.max(
          minZoom,
          (typeof current === "number" ? current : scale) * step,
        ),
      ),
    );
  }
  return (
    <>
      <div className="editor-toolbar pdf-toolbar">
        <div role="group" aria-label="PDF pages">
          <button
            className="icon-button small"
            aria-label="Previous PDF page"
            title="Previous page"
            disabled={number === 1}
            onClick={() => move(number - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <input
            key={number}
            aria-label="PDF page number"
            type="number"
            min={1}
            max={pdf.numPages}
            defaultValue={number}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const value = event.currentTarget.valueAsNumber;
              event.currentTarget.value = String(number);
              if (Number.isInteger(value)) move(value);
            }}
          />
          <span>of {pdf.numPages}</span>
          <button
            className="icon-button small"
            aria-label="Next PDF page"
            title="Next page"
            disabled={number === pdf.numPages}
            onClick={() => move(number + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <div role="group" aria-label="PDF zoom">
          <button
            className="icon-button small"
            aria-label="Zoom out PDF"
            title="Zoom out"
            disabled={scale <= minZoom}
            onClick={() => magnify(0.8)}
          >
            <Minus size={15} />
          </button>
          <button
            className="pdf-scale"
            title="Reset to 100%"
            onClick={() => setZoom(1)}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            className="icon-button small"
            aria-label="Zoom in PDF"
            title="Zoom in"
            disabled={scale >= maxZoom}
            onClick={() => magnify(1.25)}
          >
            <Plus size={15} />
          </button>
        </div>
        <div role="group" aria-label="PDF view">
          <button
            className="icon-button small"
            aria-label="Fit page"
            aria-pressed={zoom === "page"}
            title="Fit page"
            onClick={() => setZoom("page")}
          >
            <Maximize size={15} />
          </button>
          <button
            className="icon-button small"
            aria-label="Fit width"
            aria-pressed={zoom === "width"}
            title="Fit width"
            onClick={() => setZoom("width")}
          >
            <MoveHorizontal size={16} />
          </button>
          <button
            className="icon-button small"
            aria-label="Rotate PDF clockwise"
            title="Rotate clockwise"
            onClick={() => setRotation((r) => (r + 90) % 360)}
          >
            <RotateCw size={15} />
          </button>
        </div>
      </div>
      <div
        className="pdf-surface"
        ref={surface}
        aria-busy={busy}
        tabIndex={0}
        aria-label="PDF page view"
        role="region"
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          const step =
            event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
          if (step) {
            event.preventDefault();
            move(number + step);
          }
        }}
      />
      {busy && (
        <div className="pdf-rendering" role="status">
          <LoaderCircle className="spin" size={15} />
          Rendering page {number}…
        </div>
      )}
    </>
  );
}
