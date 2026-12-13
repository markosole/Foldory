import type { FileSettings } from "./types";
import { sourcePreviewKind } from "./fileTypes";

export const FONT_SIZES = [
  9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 46,
];
export const DEFAULT_FILE_SETTINGS: Required<FileSettings> = {
  rememberSession: true,
  restoreOpenFiles: true,
  rememberPositions: true,
  defaultMode: "preview",
  htmlDefaultMode: "preview",
  svgDefaultMode: "preview",
  wrapLines: true,
  lineNumbers: true,
  previewLayout: "boxed",
  previewWidth: 960,
  fullWidthPadding: 16,
  editorFontSize: 12,
  previewFontSize: 13,
};

export function fileSettings(
  value?: Partial<FileSettings>,
): Required<FileSettings> {
  return { ...DEFAULT_FILE_SETTINGS, ...value };
}

export function stepFontSize(size: number, direction: number) {
  return direction > 0
    ? (FONT_SIZES.find((value) => value > size) ?? 46)
    : ([...FONT_SIZES].reverse().find((value) => value < size) ?? 9);
}

export const FILE_VIEW_DEFAULTS = [
  {
    kind: "markdown",
    key: "defaultMode",
    label: "Default Markdown view",
    extensions: ".md, .mdx, .markdown",
  },
  {
    kind: "html",
    key: "htmlDefaultMode",
    label: "Default HTML view",
    extensions: ".html, .htm, .xhtml",
  },
  {
    kind: "svg",
    key: "svgDefaultMode",
    label: "Default SVG view",
    extensions: ".svg",
  },
] as const;

export function clearChangedFileViews(
  previous?: FileSettings,
  saved?: FileSettings,
) {
  const before = fileSettings(previous);
  const after = fileSettings(saved);
  const changed = FILE_VIEW_DEFAULTS.filter(
    ({ key }) => before[key] !== after[key],
  );
  if (!changed.length) return;
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      const match = key?.match(/^foldory:workspace:[^:]+:file:(.+):mode$/);
      if (
        key &&
        match &&
        changed.some(({ kind }) => kind === sourcePreviewKind(match[1]))
      )
        localStorage.removeItem(key);
    }
  } catch {
    // Saving file defaults still works when local session storage is disabled.
  }
}

export const isPreviewImage = (path: string) => /\.(png|jpe?g)$/i.test(path);
