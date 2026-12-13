// Resolve browser-style URLs against the source file within its project.
export function projectAssetPath(file: string, reference: string) {
  const path = reference.trim().split(/[?#]/, 1)[0];
  if (!path || path.startsWith("//")) return undefined;
  const result = path.startsWith("/") ? [] : file.split("/").slice(0, -1);
  try {
    for (const encoded of path.split("/")) {
      const segment = decodeURIComponent(encoded);
      if (!segment || segment === ".") continue;
      if (/[/:\\\x00-\x1f]/.test(segment)) return undefined;
      if (segment === "..") {
        if (!result.length) return undefined;
        result.pop();
      } else {
        result.push(segment);
      }
    }
    return result.join("/") || undefined;
  } catch {
    return undefined;
  }
}
