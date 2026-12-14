export function fileExtension(path: string) {
  const name = path.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export const MARKDOWN_EXTENSIONS = ["md", "mdx", "markdown"] as const;
export const HTML_EXTENSIONS = ["html", "htm", "xhtml"] as const;
export const IMAGE_EXTENSIONS = [
  "apng",
  "avif",
  "bmp",
  "cur",
  "dib",
  "gif",
  "ico",
  "jfif",
  "jpe",
  "jpeg",
  "jpg",
  "png",
  "webp",
] as const;
export const VIDEO_EXTENSIONS = [
  "m4v",
  "mkv",
  "mov",
  "mp4",
  "ogv",
  "webm",
] as const;
export const AUDIO_EXTENSIONS = [
  "aac",
  "flac",
  "m4a",
  "mp3",
  "oga",
  "ogg",
  "opus",
  "wav",
  "weba",
] as const;

const imageExtensions = new Set<string>(IMAGE_EXTENSIONS);
const videoExtensions = new Set<string>(VIDEO_EXTENSIONS);
const audioExtensions = new Set<string>(AUDIO_EXTENSIONS);

export function mediaKind(path: string) {
  const extension = fileExtension(path);
  if (extension === "pdf") return "pdf";
  if (imageExtensions.has(extension)) return "image";
  if (videoExtensions.has(extension)) return "video";
  if (audioExtensions.has(extension)) return "audio";
}

const markdownExtensions = new Set<string>(MARKDOWN_EXTENSIONS);
const htmlExtensions = new Set<string>(HTML_EXTENSIONS);

export function sourcePreviewKind(path: string) {
  const extension = fileExtension(path);
  if (markdownExtensions.has(extension)) return "markdown";
  if (htmlExtensions.has(extension)) return "html";
  if (extension === "svg") return "svg";
}

export function usesTextEditor(path: string) {
  return Boolean(path) && !mediaKind(path) && !/\.(csv|xlsx|docx)$/i.test(path);
}
