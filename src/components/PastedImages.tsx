import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { X } from "lucide-react";
import { endpointSettings, type useModelChoice } from "../ai";
import { isEndpointProvider } from "../aiProviders";
import type { Settings } from "../types";

type ImageItem = { url: string; size: number };
const maxBytes = 5 * 1024 * 1024;
const supportedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

function readImage(file: File) {
  return new Promise<ImageItem>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error("Could not read the pasted image."));
    reader.onload = () =>
      resolve({ url: String(reader.result), size: file.size });
    reader.readAsDataURL(file);
  });
}

function imageSupport(
  model: ReturnType<typeof useModelChoice>,
  settings: Settings,
) {
  const { provider, model: choice } = model.choice;
  if (provider === "grok") {
    const catalog = model.choices.grok.result;
    return (
      catalog?.images === true &&
      catalog.models.find((item) => item.id === choice)?.images !== false
    );
  }
  if (!isEndpointProvider(provider) && provider !== "codex") return false;
  const id =
    choice ??
    (isEndpointProvider(provider)
      ? endpointSettings(settings, provider).model
      : null);
  const known = model.choices[provider].result?.models.find(
    (item) => item.id === id,
  )?.images;
  if (known !== undefined) return known;
  if (
    (provider === "openai" || provider === "deepseek") &&
    id &&
    /^(?:gpt-3\.5-|gpt-4$|text-embedding-|deepseek-(?:chat|reasoner)$)/i.test(
      id,
    )
  )
    return false;
  return undefined;
}

export function usePastedImages(
  model: ReturnType<typeof useModelChoice>,
  settings: Settings,
  reset: number,
) {
  const [images, setImages] = useState<ImageItem[]>([]);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const generation = useRef(0);
  const support = imageSupport(model, settings);
  const incompatible =
    "This selection cannot accept images. Choose a model with image input.";
  const blocked = images.length > 0 && support === false;
  useEffect(() => {
    setImages([]);
    setError("");
    setReading(false);
    return () => {
      generation.current++;
    };
  }, [reset]);

  async function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) return;
    event.preventDefault();
    if (event.currentTarget.readOnly || reading) return;
    if (support === false) return setError(incompatible);
    if (files.some((file) => !supportedTypes.has(file.type) || !file.size))
      return setError("Paste a PNG, JPEG or WebP image.");
    if (
      images.length + files.length > 4 ||
      [...images, ...files].reduce((sum, item) => sum + item.size, 0) > maxBytes
    )
      return setError("Paste up to four images, 5 MiB total.");
    const version = generation.current;
    setError("");
    setReading(true);
    try {
      const next = await Promise.all(files.map(readImage));
      if (version === generation.current)
        setImages((current) => [...current, ...next]);
    } catch {
      if (version === generation.current)
        setError("Could not read the pasted image.");
    } finally {
      if (version === generation.current) setReading(false);
    }
  }

  return {
    images,
    paste,
    blocked,
    reading,
    clear: () => {
      setImages([]);
      setError("");
    },
    preview: (busy: boolean) => (
      <>
        {!!images.length && (
          <div className="chat-pasted-images" aria-label="Pasted images">
            {images.map((image, index) => (
              <div key={index}>
                <img alt={`Pasted image ${index + 1}`} src={image.url} />
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove pasted image ${index + 1}`}
                  onClick={() => {
                    setImages((items) =>
                      items.filter((item) => item !== image),
                    );
                    setError("");
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            <small title={model.destination}>
              {blocked
                ? "Choose a vision model."
                : `This turn only · ${model.destination}`}
              {support === undefined &&
                " · Check that your model supports images."}
            </small>
          </div>
        )}
        {reading && (
          <p className="chat-source-preparing" role="status">
            Reading image…
          </p>
        )}
        {(blocked || error) && (
          <div className="chat-image-error" role="alert">
            {blocked ? incompatible : error}
            {!blocked && (
              <button
                type="button"
                className="icon-button"
                aria-label="Dismiss image error"
                onClick={() => setError("")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
      </>
    ),
  };
}
