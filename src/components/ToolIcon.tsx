import { useEffect, useRef, useState } from "react";
import { Terminal } from "lucide-react";
import { call } from "../api";
import type { Tool } from "../types";
import { messageOf } from "../utils";

const cache = new Map<string, Promise<string | null>>();
function lookup(executable: string) {
  let pending = cache.get(executable);
  if (!pending) {
    pending = call<string | null>("tool_icon", { executable }).catch(
      () => null,
    );
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(executable, pending);
  }
  return pending;
}
export function ToolIcon({
  tool,
  size = 16,
}: {
  tool: Pick<Tool, "icon" | "executable">;
  size?: number;
}) {
  const executable = tool.executable.trim();
  const [loaded, setLoaded] = useState<{ path: string; url: string | null }>();
  const [broken, setBroken] = useState("");
  useEffect(() => {
    if (tool.icon || !executable) return;
    let active = true;
    const timer = setTimeout(
      () =>
        void lookup(executable).then((url) => {
          if (active) setLoaded({ path: executable, url });
        }),
      cache.has(executable) ? 0 : 200,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tool.icon, executable]);
  const src = tool.icon ?? (loaded?.path === executable ? loaded.url : null);
  return src?.startsWith("data:image/png;base64,") && broken !== src ? (
    <img
      alt=""
      className="custom-tool-icon"
      style={{ width: size, height: size }}
      src={src}
      onError={() => setBroken(src)}
    />
  ) : (
    <Terminal size={size} aria-hidden="true" />
  );
}

export function ToolIconEditor({
  executable,
  icon,
  onChange,
  onChoose,
}: {
  executable: string;
  icon?: string;
  onChange: (icon?: string) => void;
  onChoose: (path: string) => void;
}) {
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  async function pickImage(file: File) {
    setError("");
    if (
      file.size > 2 * 1024 * 1024 ||
      !/\.(png|jpe?g|webp|ico)$/i.test(file.name)
    )
      return setError("Choose a PNG, JPEG, WebP or ICO file up to 2 MiB.");
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const scale = Math.min(64 / image.naturalWidth, 64 / image.naturalHeight);
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      canvas
        .getContext("2d")!
        .drawImage(image, (64 - width) / 2, (64 - height) / 2, width, height);
      onChange(canvas.toDataURL("image/png"));
    } catch {
      setError("Could not read the selected icon. Choose another image.");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return (
    <div className="tool-icon-editor">
      <ToolIcon tool={{ icon, executable }} size={32} />
      <div>
        <strong>{icon ? "Custom icon" : "Automatic icon"}</strong>
        <small>
          {icon
            ? "A copy is saved with the tool."
            : "Uses the executable’s icon when available."}
        </small>
      </div>
      <button
        type="button"
        className="button small"
        onClick={() =>
          void call<string | null>("choose_executable")
            .then((path) => {
              if (path) onChoose(path);
            })
            .catch((e) => setError(messageOf(e)))
        }
      >
        Browse executable
      </button>
      <input
        hidden
        ref={fileInput}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.ico"
        aria-label="Custom icon file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void pickImage(file);
        }}
      />
      <button
        type="button"
        className="button small"
        onClick={() => fileInput.current?.click()}
      >
        Choose icon
      </button>
      {icon && (
        <button
          type="button"
          className="button small"
          onClick={() => {
            onChange();
            setError("");
          }}
        >
          Use automatic
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
