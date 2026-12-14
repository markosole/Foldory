export async function beforeNavigate(sectionOnly = false) {
  const detail = { sectionOnly, promises: [] as Promise<unknown>[] };
  window.dispatchEvent(new CustomEvent("foldory:before-navigate", { detail }));
  await Promise.all(detail.promises);
}
