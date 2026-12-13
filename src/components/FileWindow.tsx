import { getCurrentWindow } from "@tauri-apps/api/window";
import { CornerUpLeft, LoaderCircle, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fileWindows,
  listenToFileWindow,
  type FileWindowInfo,
} from "../fileWindows";
import { beforeNavigate } from "../navigation";
import type { FileSettings } from "../types";
import { messageOf } from "../utils";
import ContextMenus from "./ContextMenus";
import Editor from "./Editor";

export default function FileWindow() {
  const [info, setInfo] = useState<FileWindowInfo>();
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(100);
  const [previewLayout, setPreviewLayout] =
    useState<FileSettings["previewLayout"]>();
  const [returning, setReturning] = useState(false);
  const closing = useRef(false);
  const ready = useRef(false);
  const returningTimer = useRef<number | undefined>(undefined);
  const wheelGesture = useRef({ delta: 0, timestamp: 0 });
  const bodyRef = useRef<HTMLElement | null>(null);
  const flushRequest = useRef<string | null>(null);

  const reveal = useCallback((available: boolean) => {
    if (ready.current) return;
    ready.current = true;
    void fileWindows
      .ready()
      .then(() => {
        if (available)
          requestAnimationFrame(() => {
            const body = bodyRef.current;
            body
              ?.querySelector<HTMLElement>(".cm-content, .preview-pane, iframe")
              ?.focus();
          });
      })
      .catch((cause) => setError(messageOf(cause)));
  }, []);

  const close = useCallback(async () => {
    if (closing.current) return;
    closing.current = true;
    if (bodyRef.current) bodyRef.current.inert = true;
    try {
      await beforeNavigate();
      await fileWindows.close();
    } catch (cause) {
      if (bodyRef.current && !flushRequest.current)
        bodyRef.current.inert = false;
      setError(messageOf(cause));
      closing.current = false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let fetching = false;
    let needsRefresh = false;
    const cleanup: (() => void)[] = [];
    const register = (pending: Promise<() => void>) => {
      void pending
        .then((stop) => (active ? cleanup.push(stop) : stop()))
        .catch((cause) => {
          if (active) setError(messageOf(cause));
        });
    };
    function refresh() {
      if (!active) return;
      if (fetching) {
        needsRefresh = true;
        return;
      }
      fetching = true;
      void fileWindows
        .info()
        .then((next) => {
          if (active) {
            document.title = `${next.projectName} - ${next.path.split("/").at(-1)}`;
            setInfo(next);
          }
        })
        .catch((cause) => {
          if (active) {
            setError(messageOf(cause));
            reveal(false);
          }
        })
        .finally(() => {
          fetching = false;
          if (needsRefresh) {
            needsRefresh = false;
            refresh();
          }
        });
    }
    register(listenToFileWindow("file-window-binding-changed", refresh));
    register(
      listenToFileWindow<boolean>("file-window-returned", ({ payload }) => {
        clearTimeout(returningTimer.current);
        if (payload) void close().finally(() => setReturning(false));
        else {
          setReturning(false);
          setError("The main window could not open this file.");
        }
      }),
    );
    register(
      listenToFileWindow<[string, boolean]>(
        "file-window-flush",
        async ({ payload: [id, shutdown] }) => {
          flushRequest.current = id;
          if (shutdown && bodyRef.current) bodyRef.current.inert = true;
          try {
            await beforeNavigate();
            await fileWindows.flushed(id);
          } catch (cause) {
            const message = messageOf(cause);
            setError(message);
            await fileWindows.flushed(id, message).catch(() => {});
          }
        },
      ),
    );
    register(
      listenToFileWindow<string>(
        "file-window-flush-finished",
        ({ payload }) => {
          if (flushRequest.current !== payload) return;
          flushRequest.current = null;
          if (bodyRef.current) bodyRef.current.inert = false;
        },
      ),
    );
    register(
      getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        void close();
      }),
    );
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(returningTimer.current);
      window.removeEventListener("focus", refresh);
      cleanup.forEach((stop) => stop());
    };
  }, [close, reveal]);

  const resize = useCallback((step: number) => {
    setZoom((current) =>
      step ? Math.min(175, Math.max(75, current + step)) : 100,
    );
  }, []);

  const zoomByKey = useCallback(
    (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const step =
        event.key === "0"
          ? 0
          : event.key === "+" || event.key === "=" || event.code === "NumpadAdd"
            ? 10
            : event.key === "-" || event.code === "NumpadSubtract"
              ? -10
              : undefined;
      if (step === undefined) return;
      event.preventDefault();
      resize(step);
    },
    [resize],
  );

  const zoomByWheel = useCallback(
    (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      const direction = Math.sign(event.deltaY);
      const gesture = wheelGesture.current;
      if (
        event.timeStamp - gesture.timestamp > 180 ||
        direction !== Math.sign(gesture.delta)
      ) {
        gesture.delta = 0;
      }
      gesture.timestamp = event.timeStamp;
      // Combine small trackpad events while keeping each mouse notch one step.
      gesture.delta += event.deltaMode ? direction * 64 : event.deltaY;
      if (Math.abs(gesture.delta) < 64) return;
      gesture.delta = 0;
      resize(-direction * 10);
    },
    [resize],
  );

  useEffect(() => {
    window.addEventListener("keydown", zoomByKey, true);
    window.addEventListener("wheel", zoomByWheel, {
      capture: true,
      passive: false,
    });
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void listenToFileWindow<number>("file-window-zoom-step", ({ payload }) =>
      resize(payload),
    )
      .then((stop) => {
        if (disposed) stop();
        else cleanup = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      cleanup?.();
      window.removeEventListener("keydown", zoomByKey, true);
      window.removeEventListener("wheel", zoomByWheel, true);
    };
  }, [resize, zoomByKey, zoomByWheel]);

  async function returnToMain() {
    if (returning) return;
    setReturning(true);
    try {
      await beforeNavigate();
      returningTimer.current = window.setTimeout(() => {
        setReturning(false);
        setError("The main window did not finish opening this file.");
      }, 12000);
      await fileWindows.return();
    } catch (cause) {
      clearTimeout(returningTimer.current);
      setError(messageOf(cause));
      setReturning(false);
    }
  }

  return (
    <ContextMenus actions={[]} onError={setError}>
      <main className="detached-file-window" ref={bodyRef}>
        {error && (
          <div className="editor-notice error" role="alert">
            <span>{error}</span>
            <button className="button small" onClick={() => setError("")}>
              Dismiss
            </button>
          </div>
        )}
        {info && !info.projectAvailable && (
          <div className="editor-notice error" role="status">
            {info.projectName} is unavailable.
          </div>
        )}
        {info ? (
          <Editor
            key={`${info.projectId}:${info.path}`}
            projectId={info.projectId}
            path={info.path}
            preferences={info.preferences}
            fileWindow={info}
            windowView={{
              scale: zoom / 100,
              previewLayout,
              onPreviewLayoutChange: setPreviewLayout,
              onZoomKey: zoomByKey,
              onZoomWheel: zoomByWheel,
            }}
            onError={setError}
            onAvailability={reveal}
            windowActions={
              <>
                <div
                  className="file-zoom-controls detached-window-zoom"
                  role="group"
                  aria-label="Content zoom"
                >
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label="Zoom out"
                    title="Zoom out (Ctrl+− or Ctrl+scroll down)"
                    disabled={zoom <= 75}
                    onClick={() => resize(-10)}
                  >
                    <Minus size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button small zoom-percentage"
                    aria-label={`Reset content zoom (${zoom}%)`}
                    title="Reset content zoom (Ctrl+0)"
                    onClick={() => resize(0)}
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label="Zoom in"
                    title="Zoom in (Ctrl++ or Ctrl+scroll up)"
                    disabled={zoom >= 175}
                    onClick={() => resize(10)}
                  >
                    <Plus size={13} />
                  </button>
                </div>
                <button
                  type="button"
                  className="editor-wrap-toggle"
                  aria-label="Return to main window"
                  title="Return to main window"
                  disabled={returning || !info.projectAvailable}
                  onClick={() => void returnToMain()}
                >
                  <CornerUpLeft size={15} />
                </button>
              </>
            }
          />
        ) : (
          !error && (
            <div className="workspace-loading" role="status">
              <LoaderCircle className="spin" size={19} /> Opening file…
            </div>
          )
        )}
      </main>
    </ContextMenus>
  );
}
