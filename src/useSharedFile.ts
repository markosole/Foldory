import { useEffect, useRef, useState } from "react";
import {
  fileWindows,
  isFileWindow,
  listenToFileWindow,
  type FileDraft,
  type FileSnapshot,
} from "./fileWindows";
import { messageOf } from "./utils";
import { readPreference, writePreference } from "./useWorkspaceSession";

interface View {
  id: string;
  snapshot: FileSnapshot | null;
  pending: string | null;
  sending: Promise<void> | null;
  inputError: string;
  rejectedVersion: number | null;
  disposed: boolean;
}

export function useSharedFile(
  enabled: boolean,
  projectId: string,
  path: string,
  refreshVersion: number,
  onError: (message: string) => void,
) {
  const view = useRef<View | null>(null);
  const report = useRef(onError);
  report.current = onError;
  const [snapshot, setSnapshot] = useState<FileSnapshot | null>(null);
  const [content, setContent] = useState("");
  const [loadError, setLoadError] = useState("");
  const [inputError, setInputError] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [localDraft, setLocalDraft] = useState<FileDraft | null>(null);
  const [retry, setRetry] = useState(0);
  const draftKey = `foldory:input-draft:${projectId}:${path}:${isFileWindow ? "window" : "main"}`;
  const legacyKey = `foldory:draft:${projectId}:${path}`;

  function apply(active: View, update: FileSnapshot) {
    if (
      active.disposed ||
      (active.snapshot && update.sequence < active.snapshot.sequence)
    )
      return;
    active.snapshot = update;
    setSnapshot(update);
    if (active.pending === null && !active.sending && !active.inputError)
      setContent(update.content);
  }

  useEffect(() => {
    if (!enabled) return;
    const active: View = {
      id: crypto.randomUUID(),
      snapshot: null,
      pending: null,
      sending: null,
      inputError: "",
      rejectedVersion: null,
      disposed: false,
    };
    view.current = active;
    setSnapshot(null);
    setLoadError("");
    setInputError("");
    setSaving(false);
    setSending(false);
    let unlisten: (() => void) | undefined;
    let interval: number | undefined;
    let checking = false;
    function check() {
      if (!active.snapshot || checking || active.disposed) return;
      checking = true;
      void fileWindows
        .snapshot(active.id, true)
        .then((update) => apply(active, update))
        .catch((error) => {
          if (!active.disposed) report.current(messageOf(error));
        })
        .finally(() => {
          checking = false;
        });
    }
    void (async () => {
      unlisten = await listenToFileWindow<FileSnapshot>(
        "file-document-changed",
        ({ payload }) => {
          if (payload.documentId === active.snapshot?.documentId)
            apply(active, payload);
        },
      );
      if (active.disposed) {
        unlisten();
        return;
      }
      const initial = await fileWindows.join(active.id, projectId, path);
      if (active.disposed) {
        await fileWindows.leave(active.id);
        return;
      }
      apply(active, initial);
      const draft =
        readPreference<FileDraft | null>(draftKey, null) ??
        readPreference<FileDraft | null>(legacyKey, null);
      setLocalDraft(draft && draft.content !== initial.content ? draft : null);
      check();
      interval = window.setInterval(check, 5000);
      window.addEventListener("focus", check);
    })().catch((error) => {
      if (!active.disposed) setLoadError(messageOf(error));
    });
    return () => {
      active.disposed = true;
      unlisten?.();
      clearInterval(interval);
      window.removeEventListener("focus", check);
      if (active.snapshot) {
        void Promise.resolve(active.sending)
          .finally(() => fileWindows.leave(active.id))
          .catch(() => {});
      }
    };
  }, [enabled, projectId, path, draftKey, legacyKey, retry]);

  useEffect(() => {
    const active = view.current;
    if (enabled && active?.snapshot) {
      void fileWindows
        .snapshot(active.id, true)
        .then((update) => apply(active, update))
        .catch(() => {});
    }
  }, [enabled, refreshVersion]);

  function clearDraft(includeLegacy = false) {
    try {
      localStorage.removeItem(draftKey);
      if (includeLegacy) localStorage.removeItem(legacyKey);
    } catch {
      /* Native draft remains available. */
    }
    setLocalDraft(null);
  }

  function edit(next: string, previous?: string) {
    const active = view.current;
    if (!active?.snapshot || active.snapshot.unavailable) return;
    active.pending = next;
    setContent(next);
    writePreference(draftKey, {
      content: next,
      revision: active.snapshot.revision,
      savedAt: Date.now(),
    } satisfies FileDraft);
    if (
      !active.sending &&
      !active.inputError &&
      previous !== undefined &&
      previous !== active.snapshot.content.replace(/\r\n?/g, "\n")
    ) {
      active.inputError =
        "The shared document changed while you were editing. Your input is available as a local draft.";
      setInputError(active.inputError);
      return;
    }
    if (
      active.sending ||
      (active.inputError && active.rejectedVersion !== active.snapshot.version)
    )
      return;
    if (active.inputError) {
      active.inputError = "";
      active.rejectedVersion = null;
      setInputError("");
    }
    setSending(true);
    const initialVersion = active.snapshot.version;
    active.sending = (async () => {
      let version = initialVersion;
      while (active.pending !== null) {
        const writing = active.pending;
        active.pending = null;
        try {
          const result = await fileWindows.edit(active.id, version, writing);
          version = result.version;
          apply(active, result);
        } catch (error) {
          active.pending ??= writing;
          active.inputError = messageOf(error);
          active.rejectedVersion = version;
          if (!active.disposed) setInputError(active.inputError);
          break;
        }
      }
    })().finally(() => {
      active.sending = null;
      if (!active.disposed) {
        setSending(false);
        if (!active.inputError && active.snapshot) {
          setContent(active.snapshot.content);
          try {
            localStorage.removeItem(draftKey);
          } catch {
            /* The edit is also in the native draft. */
          }
        }
      }
    });
  }

  async function flush(reviewed?: string) {
    const active = view.current;
    if (!active?.snapshot) return;
    await active.sending;
    if (active.inputError) throw new Error(active.inputError);
    if (!active.snapshot.dirty && !reviewed) return;
    setSaving(true);
    try {
      apply(active, await fileWindows.save(active.id, reviewed));
    } finally {
      if (!active.disposed) setSaving(false);
    }
  }

  async function reload() {
    const active = view.current;
    if (!active?.snapshot) {
      setRetry((value) => value + 1);
      return;
    }
    await active.sending;
    const update = await fileWindows.recover(active.id, true);
    active.pending = null;
    active.inputError = "";
    active.rejectedVersion = null;
    setInputError("");
    clearDraft(true);
    apply(active, update);
  }

  async function restore() {
    const active = view.current;
    const draft = localDraft ?? active?.snapshot?.recovery;
    if (!active || !draft) return;
    const latest = await fileWindows.snapshot(active.id, true);
    apply(active, latest);
    if (latest.dirty || latest.revision !== draft.revision) {
      throw new Error(
        "This draft has a different base version. Copy the draft before applying it to the current file.",
      );
    }
    edit(draft.content);
    await active.sending;
    if (!active.inputError) {
      apply(active, await fileWindows.recover(active.id, false));
      clearDraft(true);
    }
  }

  async function discard() {
    const active = view.current;
    if (!active) return;
    apply(active, await fileWindows.recover(active.id, false));
    clearDraft(true);
  }

  async function retrySave() {
    const active = view.current;
    if (!active?.snapshot) {
      setRetry((value) => value + 1);
      return;
    }
    const latest = await fileWindows.snapshot(active.id, true);
    apply(active, latest);
    if (latest.unavailable) throw new Error(latest.error);
    if (active.pending !== null && active.rejectedVersion === latest.version)
      edit(active.pending);
    await flush();
  }

  const saveRef = useRef(flush);
  saveRef.current = flush;
  useEffect(() => {
    if (!enabled) return;
    function navigate(event: Event) {
      (
        event as CustomEvent<{ promises: Promise<unknown>[] }>
      ).detail.promises.push(saveRef.current());
    }
    function key(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveRef
          .current()
          .catch((error) => report.current(messageOf(error)));
      }
    }
    window.addEventListener("foldory:before-navigate", navigate);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("foldory:before-navigate", navigate);
      window.removeEventListener("keydown", key);
    };
  }, [enabled]);

  return {
    snapshot,
    content,
    loadError,
    inputError,
    sending,
    saving,
    edit,
    flush,
    reload,
    restore,
    discard,
    retrySave,
    recovery: localDraft ?? snapshot?.recovery,
  };
}
