import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
} from "react";
import ReactMarkdown, { type ExtraProps } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Check,
  Code2,
  Columns2,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  LoaderCircle,
  RotateCcw,
  WrapText,
} from "lucide-react";
import { api } from "../api";
import { useAppDialog } from "./AppDialog";
import type { FileDocument, FileSettings, FileViewMode } from "../types";
import { fileSettings, FILE_VIEW_DEFAULTS } from "../fileSettings";
import { sourcePreviewKind } from "../fileTypes";
import { useFileZoom } from "../useFileZoom";
import FileZoomControls from "./FileZoomControls";
import { readPreference, writePreference } from "../useWorkspaceSession";
import { useStoredScroll } from "../useStoredScroll";
import { projectAssetPath } from "../previewAssets";
import MarkdownCodeBlock from "./MarkdownCodeBlock";
import FileTypeIcon from "./FileTypeIcon";
import { WindowFileIcon } from "./FileActionIcons";
import AppSelect from "./AppSelect";
import {
  sharedFileDocuments,
  type FileViewOptions,
  type FileWindowInfo,
} from "../fileWindows";
import { useSharedFile } from "../useSharedFile";
import { messageOf } from "../utils";
import "./workspace.css";
const CodeSurface = lazy(() => import("./CodeSurface"));
const HtmlPreview = lazy(() => import("./HtmlPreview"));
const previewLayouts = [
  { value: "boxed", label: "Boxed" },
  { value: "full", label: "Full width" },
];

function SvgPreview({ path, content }: { path: string; content: string }) {
  const url = useMemo(
    () =>
      content.trim() &&
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`,
    [content],
  );
  const [failedUrl, setFailedUrl] = useState("");
  return (
    <div className="media-preview-surface svg-preview">
      {url && url !== failedUrl ? (
        <img
          src={url}
          alt={path.split("/").pop()}
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <p role="status">
          {url ? "This SVG could not be rendered." : "This SVG is empty."}
        </p>
      )}
    </div>
  );
}

interface Props {
  projectId: string;
  path: string;
  onError: (message: string) => void;
  refreshVersion?: number;
  preferences?: FileSettings;
  fileWindow?: FileWindowInfo;
  windowView?: {
    scale: number;
    previewLayout?: FileSettings["previewLayout"];
    onPreviewLayoutChange: (layout: FileSettings["previewLayout"]) => void;
    onZoomKey: (event: KeyboardEvent) => void;
    onZoomWheel: (event: WheelEvent) => void;
  };
  windowActions?: React.ReactNode;
  onAvailability?: (available: boolean) => void;
  onViewOptions?: (options: FileViewOptions) => void;
  onShowWindow?: (options: FileViewOptions) => void;
}
interface Draft {
  content: string;
  revision: string;
  savedAt: number;
}
interface Session {
  key: string;
  projectId: string;
  path: string;
  content: string;
  savedContent: string;
  revision: string;
  error: string;
  saving: boolean;
  disposed: boolean;
}
const pendingWrites = new Map<string, Promise<void>>();
const storageKey = (key: string) => `foldory:draft:${key}`;
function readDraft(key: string): Draft | null {
  try {
    const value = localStorage.getItem(storageKey(key));
    return value ? (JSON.parse(value) as Draft) : null;
  } catch {
    return null;
  }
}
function storeDraft(session: Session): boolean {
  try {
    if (session.content === session.savedContent)
      localStorage.removeItem(storageKey(session.key));
    else
      localStorage.setItem(
        storageKey(session.key),
        JSON.stringify({
          content: session.content,
          revision: session.revision,
          savedAt: Date.now(),
        } satisfies Draft),
      );
    return true;
  } catch {
    return false;
  }
}
interface PreviewFile {
  projectId: string;
  path: string;
  refreshVersion: number;
}

function MarkdownFileImage({
  file,
  src,
  ...props
}: ComponentPropsWithoutRef<"img"> & { file: PreviewFile }) {
  const { projectId, path, refreshVersion } = file;
  const localPath = src && projectAssetPath(path, src);
  const [asset, setAsset] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!localPath) return;
    let active = true;
    setAsset(undefined);
    void api
      .readPreviewAsset(projectId, localPath)
      .then((url) => {
        if (active) setAsset({ path: localPath, url });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, localPath, refreshVersion]);

  const url = localPath
    ? asset?.path === localPath
      ? asset.url
      : undefined
    : src && /^(https?:)?\/\//i.test(src)
      ? src
      : undefined;
  return <img {...props} src={url} />;
}

export function Markdown({
  content,
  allowImages = true,
  allowLinks = true,
  file,
}: {
  content: string;
  allowImages?: boolean;
  allowLinks?: boolean;
  file?: PreviewFile;
}) {
  const [linkError, setLinkError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const fileImage = useMemo(() => {
    if (!file) return undefined;
    return function FileImage({
      node: _node,
      ...props
    }: ComponentPropsWithoutRef<"img"> & ExtraProps) {
      return <MarkdownFileImage {...props} file={file} />;
    };
  }, [file]);
  return (
    <div className="markdown" ref={root}>
      {linkError && (
        <p role="alert" className="inline-error">
          {linkError}
        </p>
      )}
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        remarkRehypeOptions={file ? { clobberPrefix: "" } : undefined}
        rehypePlugins={
          file ? [rehypeRaw, rehypeSlug, rehypeSanitize] : undefined
        }
        disallowedElements={allowImages ? undefined : ["img"]}
        components={{
          img: fileImage,
          pre: ({ children }) => (
            <MarkdownCodeBlock>{children}</MarkdownCodeBlock>
          ),
          a: ({ children, href }) =>
            !allowLinks ? (
              <span>{children}</span>
            ) : (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault();
                  if (file && href?.startsWith("#")) {
                    let fragment = href.slice(1);
                    try {
                      fragment = decodeURIComponent(fragment);
                    } catch {
                      // Keep the literal fragment if it contains an invalid escape.
                    }
                    root.current
                      ?.querySelector(
                        `[id="${CSS.escape(`user-content-${fragment}`)}"]`,
                      )
                      ?.scrollIntoView();
                    setLinkError("");
                    return;
                  }
                  if (!href || !/^https?:\/\//i.test(href)) {
                    setLinkError(
                      "This link is not a web URL. Open local files through the Files view.",
                    );
                    return;
                  }
                  void api
                    .openExternalUrl(href)
                    .catch((error) => setLinkError(String(error)));
                }}
              >
                {children}
              </a>
            ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export default function Editor({
  projectId,
  path,
  onError,
  refreshVersion = 0,
  preferences,
  fileWindow,
  windowView,
  windowActions,
  onAvailability,
  onViewOptions,
  onShowWindow,
}: Props) {
  const dialog = useAppDialog();
  const config = fileSettings(preferences);
  const rememberPositions =
    !fileWindow && config.rememberSession && config.rememberPositions;
  const [wrapLines, setWrapLines] = useState(
    fileWindow?.options.wrap ?? config.wrapLines,
  );
  const editorRoot = useRef<HTMLElement | null>(null);
  const [document, setDocument] = useState<FileDocument | null>(null);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState<
    "saved" | "pending" | "saving" | "error"
  >("saved");
  const [saveError, setSaveError] = useState("");
  const [recovery, setRecovery] = useState<Draft | null>(null);
  const [externalNotice, setExternalNotice] = useState("");
  const seenRefresh = useRef(refreshVersion);
  const fileKind = sourcePreviewKind(path);
  const isMarkdown = fileKind === "markdown";
  const isHtml = fileKind === "html";
  const isSvg = fileKind === "svg";
  const canPreview = fileKind !== undefined;
  const previewLayout = windowView?.previewLayout ?? config.previewLayout;
  const defaultSetting = FILE_VIEW_DEFAULTS.find(
    ({ kind }) => kind === fileKind,
  );
  const defaultMode = defaultSetting ? config[defaultSetting.key] : "edit";
  const shared = useSharedFile(
    sharedFileDocuments,
    projectId,
    path,
    refreshVersion,
    onError,
  );
  const previewFile = useMemo(
    () => ({ projectId, path, refreshVersion }),
    [projectId, path, refreshVersion],
  );
  const viewKey = `foldory:${fileWindow ? "file-window" : "workspace"}:${projectId}:file:${path}`;
  const previewScroll = useStoredScroll(
    `${viewKey}:preview`,
    rememberPositions,
  );
  const [selectedView, setSelectedView] = useState(() => {
    const saved =
      fileWindow?.options.mode ??
      (rememberPositions && canPreview
        ? readPreference<FileViewMode | null>(`${viewKey}:mode`, null)
        : null);
    return {
      file: viewKey,
      defaultMode,
      mode:
        saved === "preview" || saved === "split" || saved === "edit"
          ? saved
          : defaultMode,
    };
  });
  const mode =
    selectedView.file === viewKey && selectedView.defaultMode === defaultMode
      ? selectedView.mode
      : defaultMode;
  useEffect(
    () => onViewOptions?.({ mode, wrap: wrapLines }),
    [mode, wrapLines, onViewOptions],
  );
  function setMode(next: FileViewMode) {
    setSelectedView({ file: viewKey, defaultMode, mode: next });
    if (rememberPositions) writePreference(`${viewKey}:mode`, next);
  }
  const zoom = useFileZoom(
    projectId,
    path,
    config,
    editorRoot,
    isMarkdown && mode === "preview" ? "preview" : "editor",
    !fileWindow,
  );
  const session = useRef<Session | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reportError = useRef(onError);
  reportError.current = onError;

  const updateState = useCallback((active: Session) => {
    if (!active.disposed && session.current === active) {
      setStatus(
        active.error
          ? "error"
          : active.saving
            ? "saving"
            : active.content === active.savedContent
              ? "saved"
              : "pending",
      );
      setSaveError(active.error);
    }
  }, []);

  const flush = useCallback(
    async (active: Session, force = false) => {
      if (pendingWrites.has(active.key)) await pendingWrites.get(active.key);
      if (active.content === active.savedContent) return;
      if (active.error && !force) throw new Error(active.error);
      const task = (async () => {
        active.saving = true;
        active.error = "";
        updateState(active);
        try {
          while (active.content !== active.savedContent) {
            const writing = active.content;
            const result = await api.writeFile(
              active.projectId,
              active.path,
              writing,
              active.revision,
              force,
            );
            force = false;
            active.savedContent = writing;
            active.revision = result.revision;
            storeDraft(active);
          }
        } catch (error) {
          active.error = String(error instanceof Error ? error.message : error);
          storeDraft(active);
          throw error;
        } finally {
          active.saving = false;
          updateState(active);
        }
      })();
      pendingWrites.set(active.key, task);
      try {
        await task;
      } finally {
        if (pendingWrites.get(active.key) === task)
          pendingWrites.delete(active.key);
      }
    },
    [updateState],
  );

  useEffect(() => {
    if (sharedFileDocuments) return;
    let cancelled = false;
    const key = `${projectId}:${path}`;
    setLoading(true);
    setDocument(null);
    setLoadError("");
    setSaveError("");
    setRecovery(null);
    void (async () => {
      try {
        try {
          await pendingWrites.get(key);
        } catch {
          /* Keep the draft available for recovery. */
        }
        const doc = await api.readFile(projectId, path);
        if (cancelled) return;
        const active: Session = {
          key,
          projectId,
          path,
          content: doc.content,
          savedContent: doc.content,
          revision: doc.revision,
          error: "",
          saving: false,
          disposed: false,
        };
        session.current = active;
        setDocument(doc);
        setContent(doc.content);
        setStatus("saved");
        const draft = readDraft(key);
        if (draft && draft.content !== doc.content) setRecovery(draft);
        else if (draft) localStorage.removeItem(storageKey(key));
      } catch (error) {
        if (!cancelled)
          setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timeout.current);
      const active = session.current;
      if (active?.key === key) {
        active.disposed = true;
        void flush(active).catch(() => {
          /* Draft survives navigation or application closure. */
        });
        session.current = null;
      }
    };
  }, [projectId, path, flush]);

  useEffect(() => {
    if (sharedFileDocuments) return;
    if (seenRefresh.current === refreshVersion || loading) return;
    const active = session.current;
    if (!active || active.disposed) return;
    seenRefresh.current = refreshVersion;
    let cancelled = false;
    void api
      .readFile(projectId, path)
      .then((latest) => {
        if (
          cancelled ||
          session.current !== active ||
          active.disposed ||
          latest.revision === active.revision
        )
          return;
        if (
          active.content !== active.savedContent ||
          active.saving ||
          active.error ||
          recovery
        ) {
          active.error =
            "CONFLICT: The assistant changed this file on disk. Your local edits are preserved. Reload the disk version or review your edits before overwriting.";
          storeDraft(active);
          updateState(active);
          return;
        }
        active.content = latest.content;
        active.savedContent = latest.content;
        active.revision = latest.revision;
        setDocument(latest);
        setContent(latest.content);
        setExternalNotice("");
        updateState(active);
      })
      .catch((cause) => {
        if (!cancelled)
          setExternalNotice(
            `The assistant updated this file, but the preview could not refresh. ${cause instanceof Error ? cause.message : String(cause)}`,
          );
      });
    return () => {
      cancelled = true;
    };
  }, [refreshVersion, projectId, path, loading, recovery, updateState]);

  useEffect(() => {
    if (sharedFileDocuments) return;
    const beforeNavigate = (event: Event) => {
      const active = session.current;
      if (active)
        (
          event as CustomEvent<{ promises: Promise<unknown>[] }>
        ).detail.promises.push(flush(active));
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const active = session.current;
      if (active && active.content !== active.savedContent) {
        storeDraft(active);
        event.preventDefault();
      }
    };
    window.addEventListener("foldory:before-navigate", beforeNavigate);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("foldory:before-navigate", beforeNavigate);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [flush]);

  function edit(next: string) {
    const active = session.current;
    if (!active) return;
    active.content = next;
    setContent(next);
    if (!storeDraft(active))
      reportError.current(
        "Local draft storage is full. Keep this file open until it is saved to disk.",
      );
    updateState(active);
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => {
      void flush(active).catch(() => {});
    }, 650);
  }
  async function reload() {
    try {
      const doc = await api.readFile(projectId, path);
      const active = session.current;
      if (!active) return;
      const previous: Draft = {
        content: active.content,
        revision: active.revision,
        savedAt: Date.now(),
      };
      active.content = doc.content;
      active.savedContent = doc.content;
      active.revision = doc.revision;
      active.error = "";
      setDocument(doc);
      setContent(doc.content);
      setExternalNotice("");
      updateState(active);
      if (previous.content !== doc.content) setRecovery(previous);
    } catch (error) {
      reportError.current(String(error));
    }
  }
  async function overwrite() {
    if (
      !(await dialog.confirm({
        title: "Replace file on disk?",
        message:
          "Replace the current file on disk with your edited version? Your local draft will be kept if saving fails.",
        confirmLabel: "Replace file",
        danger: true,
      }))
    )
      return;
    const active = session.current;
    if (active) {
      active.error = "";
      try {
        await flush(active, true);
      } catch {
        /* Error shown in editor. */
      }
    }
  }
  function restore() {
    const active = session.current;
    if (!active || !recovery) return;
    active.revision = recovery.revision;
    active.error = "";
    edit(recovery.content);
    setRecovery(null);
    if (canPreview) setMode("split");
  }

  const activeContent = sharedFileDocuments ? shared.content : content;
  const activeLoading = sharedFileDocuments
    ? !shared.snapshot && !shared.loadError
    : loading;
  const activeLoadError = sharedFileDocuments ? shared.loadError : loadError;
  const activeSaveError = sharedFileDocuments
    ? shared.inputError || shared.snapshot?.error
    : saveError;
  const activeRecovery = sharedFileDocuments ? shared.recovery : recovery;
  const activeStatus = sharedFileDocuments
    ? activeSaveError
      ? "error"
      : shared.saving
        ? "saving"
        : shared.sending || shared.snapshot?.dirty
          ? "pending"
          : "saved"
    : status;
  useEffect(() => {
    if (!activeLoading) onAvailability?.(!activeLoadError);
  }, [activeLoading, activeLoadError, onAvailability]);

  function run(action: () => void | Promise<void>) {
    void Promise.resolve()
      .then(action)
      .catch((error) => onError(messageOf(error)));
  }

  async function reloadShared() {
    if (
      (shared.snapshot?.dirty || shared.inputError) &&
      !(await dialog.confirm({
        title: "Reload disk version?",
        message:
          "Reloading discards the edited buffer. Copy the draft first if you need to keep those edits.",
        confirmLabel: "Reload disk version",
        danger: true,
      }))
    )
      return;
    await shared.reload();
  }

  async function overwriteShared() {
    const revision = shared.snapshot?.conflictRevision;
    if (
      revision &&
      (await dialog.confirm({
        title: "Replace the disk version?",
        message:
          "Save the current shared edits over the version Foldory detected on disk.",
        confirmLabel: "Replace file",
        danger: true,
      }))
    )
      await shared.flush(revision);
  }

  if (activeLoading)
    return (
      <div className="workspace-loading">
        <LoaderCircle className="spin" size={19} /> Opening {path}…
      </div>
    );
  if (activeLoadError || (!sharedFileDocuments && !document))
    return (
      <div className="empty-state editor-error">
        <FileText size={32} />
        <h3>Unable to open this file</h3>
        <p>{activeLoadError}</p>
        {sharedFileDocuments && (
          <button className="button" onClick={() => run(shared.reload)}>
            Retry
          </button>
        )}
        {!fileWindow && (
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
        )}
      </div>
    );

  const markdown = isMarkdown ? (
    <Markdown
      file={previewFile}
      content={
        activeContent ||
        "*This document is empty. Switch to Edit to start writing.*"
      }
    />
  ) : null;
  const preview = markdown ? (
    <div
      className={`preview-pane file-preview preview-${previewLayout}${windowView ? " detached-preview detached-markdown-preview" : ""}`}
      ref={previewScroll}
      tabIndex={0}
      aria-label="File preview"
    >
      {windowView ? (
        <div className="detached-preview-area">{markdown}</div>
      ) : (
        markdown
      )}
    </div>
  ) : isHtml ? (
    <Suspense
      fallback={
        <div className="workspace-loading html-preview">Loading preview…</div>
      }
    >
      <HtmlPreview
        content={activeContent}
        {...{ projectId, path, refreshVersion }}
        scale={windowView?.scale}
        boxedWidth={
          windowView && previewLayout === "boxed"
            ? config.previewWidth
            : undefined
        }
        padding={windowView ? config.fullWidthPadding : undefined}
        onZoomKey={windowView?.onZoomKey}
        onZoomWheel={windowView?.onZoomWheel}
      />
    </Suspense>
  ) : isSvg ? (
    <SvgPreview path={path} content={activeContent} />
  ) : null;

  return (
    <section
      ref={editorRoot}
      className="document-editor file-editor"
      aria-label={`Editor for ${path}`}
      style={
        {
          "--editor-font-size": `${zoom.editor * (windowView?.scale ?? 1)}px`,
          "--preview-font-size": `${zoom.preview}px`,
          "--preview-width": `${config.previewWidth}px`,
          "--preview-padding": `${config.fullWidthPadding}px`,
          "--detached-content-scale": windowView?.scale,
        } as CSSProperties
      }
      onPointerDownCapture={(event) => {
        if ((event.target as HTMLElement).closest(".preview-pane"))
          zoom.setTarget("preview");
        else if ((event.target as HTMLElement).closest(".code-pane"))
          zoom.setTarget("editor");
      }}
      onFocusCapture={(event) => {
        if (event.target.closest(".preview-pane")) zoom.setTarget("preview");
        else if (event.target.closest(".code-pane")) zoom.setTarget("editor");
      }}
    >
      <div className="editor-toolbar">
        <span className="editor-filename" title={path}>
          <FileTypeIcon path={path} size={15} />
          {path}
        </span>
        <span
          className={`save-state ${activeStatus}${fileWindow ? " detached-save-state" : ""}`}
          role="status"
        >
          {activeStatus === "saving" ? (
            <LoaderCircle size={13} className="spin" />
          ) : activeStatus === "error" ? (
            <AlertTriangle size={13} />
          ) : (
            <Check size={13} />
          )}{" "}
          {activeStatus === "saved"
            ? "Saved"
            : activeStatus === "pending"
              ? "Unsaved changes"
              : activeStatus === "saving"
                ? "Saving…"
                : "Save needs attention"}
        </span>
        {!fileWindow && (!(isHtml || isSvg) || mode !== "preview") && (
          <FileZoomControls {...zoom} />
        )}
        {(!canPreview || mode !== "preview") && (
          <button
            type="button"
            className="editor-wrap-toggle"
            aria-label="Text wrap"
            aria-pressed={wrapLines}
            title={wrapLines ? "Disable text wrap" : "Enable text wrap"}
            onClick={() => setWrapLines((value) => !value)}
          >
            <WrapText size={16} />
          </button>
        )}
        {canPreview && (
          <div
            className="view-switch"
            role="group"
            aria-label={
              isHtml ? "HTML view" : isSvg ? "SVG view" : "Markdown view"
            }
          >
            {(
              [
                ["preview", Eye, "Preview"],
                ["edit", Code2, "Edit"],
                ["split", Columns2, "Split"],
              ] as const
            ).map(([value, Icon, label]) => (
              <button
                key={value}
                className={mode === value ? "active" : ""}
                title={label}
                aria-label={label}
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              >
                <Icon size={14} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
        {canPreview && windowView && (
          <AppSelect
            compact
            className="detached-preview-layout"
            aria-label="Preview width"
            title="Preview width"
            value={previewLayout}
            options={previewLayouts}
            onChange={(value) =>
              windowView.onPreviewLayoutChange(
                value === "full" ? "full" : "boxed",
              )
            }
          />
        )}
        {onShowWindow && (
          <button
            type="button"
            className="icon-button small"
            aria-label="Show in new window"
            title="Magic Window · Show in new window"
            onClick={() => onShowWindow({ mode, wrap: wrapLines })}
          >
            <WindowFileIcon />
          </button>
        )}
        {windowActions}
      </div>
      {activeRecovery && (
        <div className="editor-notice">
          <RotateCcw size={16} />
          <span>
            A recovered local draft is available from{" "}
            {new Date(activeRecovery.savedAt).toLocaleString()}.
          </span>
          <button
            className="button small"
            onClick={() =>
              sharedFileDocuments ? run(shared.restore) : restore()
            }
          >
            Restore draft
          </button>
          <button
            className="button small ghost"
            onClick={() => {
              if (sharedFileDocuments) {
                run(shared.discard);
                return;
              }
              localStorage.removeItem(storageKey(`${projectId}:${path}`));
              setRecovery(null);
            }}
          >
            Discard draft
          </button>
          {sharedFileDocuments && (
            <button
              className="button small ghost"
              onClick={() =>
                run(() => navigator.clipboard.writeText(activeRecovery.content))
              }
            >
              Copy draft
            </button>
          )}
        </div>
      )}
      {activeSaveError && (
        <div className="editor-notice error" role="alert">
          <AlertTriangle size={17} />
          <span>
            {activeSaveError}
            {!sharedFileDocuments &&
              " Your edited text remains here and in a local recovery draft."}
          </span>
          <button
            className="button small"
            onClick={() => {
              if (sharedFileDocuments) {
                run(shared.retrySave);
                return;
              }
              const active = session.current;
              if (active) {
                active.error = "";
                void flush(active).catch(() => {});
              }
            }}
          >
            Retry
          </button>
          {!shared.snapshot?.unavailable && (
            <button
              className="button small"
              onClick={() =>
                sharedFileDocuments ? run(reloadShared) : void reload()
              }
            >
              Reload disk version
            </button>
          )}
          {(!sharedFileDocuments || shared.snapshot?.conflictRevision) && (
            <button
              className="button small"
              onClick={() =>
                sharedFileDocuments ? run(overwriteShared) : void overwrite()
              }
            >
              Overwrite disk
            </button>
          )}
          {sharedFileDocuments && (
            <button
              className="button small"
              onClick={() =>
                run(() => navigator.clipboard.writeText(activeContent))
              }
            >
              Copy draft
            </button>
          )}
        </div>
      )}
      {shared.snapshot?.dirty && shared.snapshot.draftError && (
        <p className="editor-notice error" role="alert">
          Foldory could not store a recovery draft. Keep this file open until it
          saves.
        </p>
      )}
      {externalNotice && (
        <div className="editor-notice error" role="alert">
          <AlertTriangle size={17} />
          <span>{externalNotice}</span>
          <button className="button small" onClick={() => void reload()}>
            Reload disk version
          </button>
        </div>
      )}
      <div className={`editor-body mode-${canPreview ? mode : "edit"}`}>
        {(!canPreview || mode !== "preview") && (
          <div className="code-pane">
            <Suspense
              fallback={
                <div className="workspace-loading">
                  <LoaderCircle size={17} className="spin" />
                  Loading editor…
                </div>
              }
            >
              <CodeSurface
                path={path}
                content={activeContent}
                onChange={sharedFileDocuments ? shared.edit : edit}
                wrapLines={wrapLines}
                stateKey={viewKey}
                rememberPosition={rememberPositions}
                lineNumbers={config.lineNumbers}
                readOnly={shared.snapshot?.unavailable}
                remoteSync={sharedFileDocuments}
              />
            </Suspense>
          </div>
        )}
        {mode !== "edit" &&
          preview &&
          (windowView && isSvg ? (
            <div className={`detached-preview preview-${previewLayout}`}>
              <div className="detached-preview-area">{preview}</div>
            </div>
          ) : (
            preview
          ))}
      </div>
      <footer className="editor-footer">
        {fileWindow && (
          <span className="file-window-project" title={fileWindow.projectName}>
            <Folder size={14} color={fileWindow.color} aria-hidden="true" />
            <span>{fileWindow.projectName}</span>
          </span>
        )}
        <span>UTF-8</span>
        <span>
          {isMarkdown
            ? "Markdown"
            : isHtml
              ? "HTML"
              : path.split(".").pop()?.toUpperCase() || "Plain text"}
        </span>
        <span>{activeContent.split("\n").length.toLocaleString()} lines</span>
        {fileWindow ? (
          <span className={`save-state ${activeStatus}`}>
            {activeStatus === "error"
              ? "Save needs attention"
              : activeStatus === "saving"
                ? "Saving…"
                : activeStatus === "pending"
                  ? "Unsaved changes"
                  : "Saved"}
          </span>
        ) : (
          <span>Autosave · Ctrl+Z undo · Ctrl+F find</span>
        )}
      </footer>
    </section>
  );
}
