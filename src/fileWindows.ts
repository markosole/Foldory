import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { EventCallback } from "@tauri-apps/api/event";
import { call } from "./api";
import type { FileSettings, FileViewMode } from "./types";

export const webviewLabel = (() => {
  try {
    return getCurrentWebview().label;
  } catch {
    return undefined;
  }
})();
export const sharedFileDocuments = webviewLabel !== undefined;
export const isFileWindow = webviewLabel?.startsWith("file-window-") ?? false;

export function listenToFileWindow<T>(
  event: string,
  handler: EventCallback<T>,
) {
  return getCurrentWebviewWindow().listen(event, handler);
}

export interface FileViewOptions {
  mode?: FileViewMode;
  wrap?: boolean;
}

export interface FileWindowTarget {
  projectId: string;
  path: string;
}

export interface FileWindowInfo extends FileWindowTarget {
  projectName: string;
  color: string;
  preferences: FileSettings;
  options: FileViewOptions;
  projectAvailable: boolean;
}

export interface FileDraft {
  content: string;
  revision: string;
  savedAt: number;
}

export interface FileSnapshot {
  documentId: string;
  version: number;
  sequence: number;
  content: string;
  revision: string;
  dirty: boolean;
  error: string;
  unavailable: boolean;
  conflictRevision: string | null;
  recovery: FileDraft | null;
  draftError: boolean;
}

export const fileWindows = {
  show: (projectId: string, path: string, options: FileViewOptions = {}) =>
    call<void>("show_file_window", { projectId, path, options }),
  info: () => call<FileWindowInfo>("file_window_info"),
  ready: () => call<void>("file_window_ready"),
  close: () => call<void>("file_window_close"),
  zoom: (percent: number) => call<void>("file_window_zoom", { percent }),
  return: () => call<void>("file_window_return"),
  returned: (label: string, accepted: boolean) =>
    call<void>("file_window_returned", { label, accepted }),
  count: () => call<number>("file_window_count"),
  flushed: (requestId: string, error?: string) =>
    call<void>("file_window_flushed", { requestId, error }),
  flush: (shutdown = false) => call<void>("flush_file_windows", { shutdown }),
  join: (viewId: string, projectId: string, path: string) =>
    call<FileSnapshot>("file_document_join", { viewId, projectId, path }),
  leave: (viewId: string) => call<void>("file_document_leave", { viewId }),
  snapshot: (viewId: string, reconcile: boolean) =>
    call<FileSnapshot>("file_document_snapshot", { viewId, reconcile }),
  edit: (viewId: string, version: number, content: string) =>
    call<FileSnapshot>("file_document_edit", { viewId, version, content }),
  save: (viewId: string, reviewed?: string) =>
    call<FileSnapshot>("file_document_save", { viewId, reviewed }),
  recover: (viewId: string, reload: boolean) =>
    call<FileSnapshot>("file_document_recover", { viewId, reload }),
};
