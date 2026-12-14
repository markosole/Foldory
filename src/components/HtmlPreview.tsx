import { useDeferredValue, useEffect, useLayoutEffect, useState } from "react";
import {
  defaultTreeAdapter as tree,
  html,
  parse,
  serialize,
  type DefaultTreeAdapterTypes,
} from "parse5";
import postcss, { type AtRule, type Declaration, type Root } from "postcss";
import valueParser, { type Node as CssValue } from "postcss-value-parser";
import { api } from "../api";
import { projectAssetPath } from "../previewAssets";
import { sharedFileDocuments } from "../fileWindows";

type Element = DefaultTreeAdapterTypes.Element;
const previewPolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const removedTags = new Set([
  "animate",
  "animateMotion",
  "animateTransform",
  "base",
  "embed",
  "frame",
  "iframe",
  "object",
  "portal",
  "script",
  "set",
  "template",
]);
const dataAsset = /^data:(?:image|font)\//i;

function cssUrl(node: CssValue | undefined) {
  return node?.type === "function" && node.value.toLowerCase() === "url"
    ? node.nodes[0]?.value
    : undefined;
}

async function previewDocument(
  content: string,
  projectId: string,
  path: string,
  signal: AbortSignal,
) {
  const document = parse(content, { scriptingEnabled: false });
  const page = document.childNodes.find(tree.isElementNode)!;
  const head = page.childNodes.find(
    (node): node is Element =>
      tree.isElementNode(node) && node.tagName === "head",
  )!;
  const policy = tree.createElement("meta", html.NS.HTML, [
    { name: "http-equiv", value: "Content-Security-Policy" },
    { name: "content", value: previewPolicy },
  ]);
  if (head.childNodes[0]) tree.insertBefore(head, policy, head.childNodes[0]);
  else tree.appendChild(head, policy);

  const assets = new Map<string, string | undefined>();
  const stylesheets = new Map<string, string | undefined>();
  let bytesRemaining = 24 * 1024 * 1024;
  async function load(
    cache: Map<string, string | undefined>,
    file: string,
    read: () => Promise<string>,
  ) {
    if (signal.aborted || bytesRemaining <= 0) return undefined;
    if (!cache.has(file)) {
      if (assets.size + stylesheets.size >= 64) return undefined;
      const value = await read().catch(() => undefined);
      cache.set(
        file,
        value && value.length <= bytesRemaining ? value : undefined,
      );
    }
    const value = cache.get(file);
    if (!value || value.length > bytesRemaining) return undefined;
    bytesRemaining -= value.length;
    return value;
  }

  async function asset(from: string, url: string) {
    if (dataAsset.test(url)) return url;
    const file = projectAssetPath(from, url);
    if (!file) return undefined;
    const data = await load(assets, file, () =>
      api.readPreviewAsset(projectId, file),
    );
    const fragment = url.indexOf("#");
    return data && fragment >= 0 ? data + url.slice(fragment) : data;
  }

  async function cssValue(value: string, from: string) {
    const parsed = valueParser(value);
    const urls: CssValue[] = [];
    parsed.walk((node) => {
      if (cssUrl(node) !== undefined) urls.push(node);
    });
    for (const node of urls) {
      if (node.type !== "function") continue;
      const url = cssUrl(node)!;
      if (url.startsWith("#")) continue;
      const data = await asset(from, url);
      node.nodes = [
        {
          type: "string",
          quote: '"',
          value: data ?? "data:,",
          sourceIndex: 0,
          sourceEndIndex: 0,
        },
      ];
    }
    return parsed.toString();
  }

  async function stylesheet(file: string, ancestors: readonly string[] = []) {
    if (ancestors.includes(file) || ancestors.length >= 8) return "";
    const css = await load(
      stylesheets,
      file,
      async () => (await api.readFile(projectId, file)).content,
    );
    return css ? rewriteCss(css, file, [...ancestors, file]) : "";
  }

  async function rewriteCss(
    css: string,
    from: string,
    ancestors: readonly string[] = [],
  ) {
    let root: Root;
    try {
      root = postcss.parse(css);
    } catch {
      // The browser can still render valid rules in a partially edited stylesheet.
      return css;
    }
    const declarations: Declaration[] = [];
    const imports: AtRule[] = [];
    root.walkDecls((rule) => {
      declarations.push(rule);
    });
    root.walkAtRules("import", (rule) => {
      imports.push(rule);
    });
    for (const rule of declarations) {
      if (/url\(/i.test(rule.value))
        rule.value = await cssValue(rule.value, from);
    }
    for (const rule of imports) {
      const [reference, ...condition] = valueParser(rule.params).nodes;
      const url =
        reference?.type === "string" ? reference.value : cssUrl(reference);
      const file = url && projectAssetPath(from, url);
      if (
        !file ||
        !/\.css$/i.test(file) ||
        condition.some((node) => node.value.trim())
      ) {
        rule.remove();
        continue;
      }
      rule.replaceWith(await stylesheet(file, ancestors));
    }
    return root.toString();
  }

  const pending = [page];
  while (pending.length && !signal.aborted) {
    const node = pending.pop()!;
    if (node === policy) continue;
    const { tagName } = node;
    const attribute = (name: string) =>
      node.attrs.find((attr) => attr.name === name)?.value;
    if (
      removedTags.has(tagName) ||
      (tagName === "meta" && attribute("http-equiv") !== undefined)
    ) {
      tree.detachNode(node);
      continue;
    }
    if (tagName === "link" || tagName === "style") {
      const href = attribute("href");
      const media = attribute("media");
      const style = tagName === "style" ? serialize(node) : "";
      const file = href && projectAssetPath(path, href);
      const css =
        tagName === "style"
          ? await rewriteCss(style, path)
          : attribute("rel")
                ?.toLowerCase()
                .split(/\s+/)
                .includes("stylesheet") &&
              file &&
              /\.css$/i.test(file) &&
              attribute("disabled") === undefined
            ? await stylesheet(file)
            : "";
      if (css) {
        const replacement = tree.createElement(
          "style",
          html.NS.HTML,
          media ? [{ name: "media", value: media }] : [],
        );
        tree.insertText(replacement, css.replace(/<\/style/gi, "<\\/style"));
        tree.insertBefore(node.parentNode!, replacement, node);
      }
      tree.detachNode(node);
      continue;
    }
    const attributes: Element["attrs"] = [];
    for (const attr of node.attrs) {
      const { name, value } = attr;
      if (
        name.startsWith("on") ||
        [
          "ping",
          "srcset",
          "target",
          "download",
          "action",
          "formaction",
          "srcdoc",
        ].includes(name)
      )
        continue;
      if (name === "href") {
        if (value.trim().startsWith("#")) {
          const href =
            tagName === "a" || tagName === "area"
              ? "about:srcdoc" + value.trim()
              : value.trim();
          attributes.push({ ...attr, value: href });
        } else if (tagName === "image") {
          const src = await asset(path, value);
          if (src) attributes.push({ ...attr, value: src });
        }
      } else if (name === "src" || name === "poster" || name === "background") {
        if (tagName !== "img" && name === "src") continue;
        const src = await asset(path, value);
        if (src) attributes.push({ ...attr, value: src });
      } else if (name === "style" && /url\(/i.test(value)) {
        attributes.push({ ...attr, value: await cssValue(value, path) });
      } else {
        attributes.push(attr);
      }
    }
    node.attrs = attributes;
    for (let index = node.childNodes.length - 1; index >= 0; index--) {
      const child = node.childNodes[index];
      if (tree.isElementNode(child)) pending.push(child);
    }
  }
  return serialize(document, { scriptingEnabled: false });
}

export default function HtmlPreview({
  content,
  projectId,
  path,
  refreshVersion,
  scale,
  boxedWidth,
  padding = 0,
  onZoomKey,
  onZoomWheel,
}: {
  content: string;
  projectId: string;
  path: string;
  refreshVersion: number;
  scale?: number;
  boxedWidth?: number;
  padding?: number;
  onZoomKey?: (event: KeyboardEvent) => void;
  onZoomWheel?: (event: WheelEvent) => void;
}) {
  const deferredContent = useDeferredValue(content);
  const [markup, setMarkup] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [assetRefresh, setAssetRefresh] = useState(0);
  const [frameDocument, setFrameDocument] = useState<Document | null>(null);
  useLayoutEffect(() => {
    if (!frameDocument || scale === undefined) return;
    const root = frameDocument.documentElement.style;
    root.setProperty("zoom", String(scale), "important");
    // Keep the frame at full pane width so its scrollbar stays at the edge.
    // Offset the page inside the frame in unzoomed units.
    root.setProperty("box-sizing", "border-box", "important");
    root.setProperty(
      "padding-inline",
      boxedWidth === undefined
        ? `${padding / scale}px`
        : `max(clamp(${12 / scale}px, 3vw, ${36 / scale}px), calc((100% - ${boxedWidth / scale}px) / 2))`,
      "important",
    );
  }, [frameDocument, scale, boxedWidth, padding]);
  useEffect(() => {
    if (!frameDocument || !onZoomKey || !onZoomWheel) return;
    frameDocument.addEventListener("keydown", onZoomKey, true);
    frameDocument.addEventListener("wheel", onZoomWheel, {
      capture: true,
      passive: false,
    });
    return () => {
      frameDocument.removeEventListener("keydown", onZoomKey, true);
      frameDocument.removeEventListener("wheel", onZoomWheel, true);
    };
  }, [frameDocument, onZoomKey, onZoomWheel]);
  useEffect(() => {
    if (!sharedFileDocuments) return;
    const timer = window.setInterval(
      () => setAssetRefresh((value) => value + 1),
      5000,
    );
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void previewDocument(
      deferredContent,
      projectId,
      path,
      controller.signal,
    ).then(
      (next) => {
        if (controller.signal.aborted) return;
        setFailed(false);
        setMarkup(next);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [deferredContent, projectId, path, refreshVersion, assetRefresh]);

  if (failed || markup === undefined)
    return (
      <div
        className="workspace-loading html-preview"
        role={failed ? "alert" : "status"}
      >
        {failed
          ? "This HTML preview could not be rendered."
          : "Rendering HTML…"}
      </div>
    );
  return (
    <iframe
      className="html-preview"
      // The parent handles input and scaling. The preview has no script permission.
      sandbox={scale === undefined ? "" : "allow-same-origin"}
      referrerPolicy="no-referrer"
      srcDoc={markup}
      title={`HTML preview for ${path}`}
      onLoad={
        scale === undefined
          ? undefined
          : ({ currentTarget }) => {
              const document = currentTarget.contentDocument;
              setFrameDocument(
                document?.URL.split("#")[0] === "about:srcdoc"
                  ? document
                  : null,
              );
            }
      }
    />
  );
}
