import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileWarning,
  LoaderCircle,
} from "lucide-react";
import { api } from "../api";
import { fileExtension, mediaKind } from "../fileTypes";
import FileTypeIcon from "./FileTypeIcon";

export default function MediaPreview({
  projectId,
  path,
  kind,
  onNavigate,
  onError,
  refreshVersion = 0,
}: {
  projectId: string;
  path: string;
  kind: "image" | "audio" | "video";
  onNavigate: (path: string) => void;
  onError: (message: string) => void;
  refreshVersion?: number;
}) {
  const root = useRef<HTMLElement | null>(null);
  const [source, setSource] = useState("");
  const [siblings, setSiblings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [navigationError, setNavigationError] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [attempt, setAttempt] = useState(0);
  const isImage = kind === "image";
  const filename = path.split("/").pop();
  const unavailable = () =>
    setError(
      isImage
        ? "This image could not be decoded."
        : "This file’s audio or video codec could not be played.",
    );
  useEffect(() => {
    let active = true;
    setSource("");
    setError("");
    setDimensions("");
    const open = isImage ? api.readImage : api.openMediaPreview;
    open(projectId, path)
      .then((value) => {
        if (active) setSource(value);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    root.current?.focus({ preventScroll: true });
    return () => {
      active = false;
    };
  }, [projectId, path, isImage, refreshVersion, attempt]);
  const directory = path.split("/").slice(0, -1).join("/");
  useEffect(() => {
    if (!isImage) return;
    let active = true;
    setSiblings([]);
    setNavigationError("");
    api
      .listDirectory(projectId, directory)
      .then((entries) => {
        if (active)
          setSiblings(
            entries
              .filter(
                (entry) =>
                  !entry.directory && mediaKind(entry.path) === "image",
              )
              .map((entry) => entry.path),
          );
      })
      .catch((reason) => {
        if (active)
          setNavigationError(`Could not list nearby images. ${String(reason)}`);
      });
    return () => {
      active = false;
    };
  }, [projectId, directory, isImage, refreshVersion, attempt]);
  const index = siblings.indexOf(path);
  const canNavigate = index >= 0 && siblings.length > 1;
  function move(direction: number) {
    if (canNavigate)
      onNavigate(
        siblings[(index + direction + siblings.length) % siblings.length],
      );
  }
  return (
    <section
      ref={root}
      className="document-editor media-preview"
      tabIndex={0}
      aria-label={`${kind[0].toUpperCase()}${kind.slice(1)} preview for ${path}`}
      onKeyDown={(event) => {
        if (!canNavigate || event.ctrlKey || event.metaKey || event.altKey)
          return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="editor-toolbar media-preview-toolbar">
        <span className="editor-filename" title={path}>
          <FileTypeIcon path={path} size={15} />
          {path}
        </span>
        {isImage && (
          <div
            className="image-navigation"
            role="group"
            aria-label="Browse images"
          >
            <button
              type="button"
              className="icon-button small"
              aria-label="Previous image"
              title="Previous image (←)"
              disabled={!canNavigate}
              onClick={() => move(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <span>
              {index >= 0 ? `${index + 1} / ${siblings.length}` : "Image"}
            </span>
            <button
              type="button"
              className="icon-button small"
              aria-label="Next image"
              title="Next image (→)"
              disabled={!canNavigate}
              onClick={() => move(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
      </div>
      {navigationError && (
        <div className="editor-notice error" role="status">
          {navigationError}
        </div>
      )}
      {error ? (
        <div className="empty-state" role="alert">
          <FileWarning size={32} />
          <p>{error}</p>
          <div className="media-preview-actions">
            <button
              className="button"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Retry {kind}
            </button>
            <button
              className="button"
              onClick={() =>
                void api
                  .launchTool(projectId, "default", path)
                  .catch((error) => onError(String(error)))
              }
            >
              <ExternalLink size={15} /> Open in default app
            </button>
          </div>
        </div>
      ) : !source ? (
        <div className="workspace-loading" role="status">
          <LoaderCircle size={18} className="spin" />
          Loading {kind}…
        </div>
      ) : (
        <div className="media-preview-surface">
          {isImage ? (
            <img
              src={source}
              alt={filename}
              onLoad={(event) => {
                const image = event.currentTarget;
                setDimensions(
                  `${image.naturalWidth} × ${image.naturalHeight} px`,
                );
              }}
              onError={unavailable}
            />
          ) : kind === "video" ? (
            <video
              aria-label={filename}
              controls
              playsInline
              preload="metadata"
              src={source}
              onLoadedMetadata={(event) => {
                const { videoWidth, videoHeight } = event.currentTarget;
                if (videoWidth && videoHeight)
                  setDimensions(`${videoWidth} × ${videoHeight} px`);
              }}
              onError={unavailable}
            />
          ) : (
            <audio
              aria-label={filename}
              controls
              preload="metadata"
              src={source}
              onError={unavailable}
            />
          )}
        </div>
      )}
      <footer className="editor-footer">
        <span>{fileExtension(path).toUpperCase()}</span>
        {dimensions && <span>{dimensions}</span>}
        {canNavigate && <span>Use ← / → to browse images in this folder</span>}
      </footer>
    </section>
  );
}
