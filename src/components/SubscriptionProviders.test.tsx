import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { call } from "../api";
import { providerLabels, type Provider } from "../ai";
import { ProviderIcon } from "./AiModelPicker";
import { SubscriptionProviders } from "./AiConnectionSettings";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../api", () => ({ call: vi.fn(), api: {} }));
afterEach(cleanup);

it("uses distinct local artwork for every named endpoint and subscription", () => {
  const providers = (Object.keys(providerLabels) as Provider[]).filter(
    (id) => id !== "custom",
  );
  const { container } = render(
    <>
      {providers.map((id) => (
        <ProviderIcon provider={id} key={id} />
      ))}
    </>,
  );
  const paths = Array.from(container.querySelectorAll("img"), (img) =>
    img.getAttribute("src"),
  );
  expect(paths).toHaveLength(providers.length);
  expect(paths.every((path) => path && !/^https?:/.test(path))).toBe(true);
  // Codex and OpenAI share their logo.
  expect(new Set(paths).size).toBe(providers.length - 1);
});

it("disconnects only the chosen subscription, reconnects and refreshes its catalog", async () => {
  let disconnected = false;
  let fail = false;
  vi.mocked(call).mockImplementation(async (command, args) => {
    if (command === "ai_provider_catalog")
      return {
        connection:
          args?.provider === "grok" && disconnected ? "disconnected" : "ready",
        models: [{ id: "example", label: "Example" }],
        detail: null,
      };
    if (command === "disconnect_ai_provider") {
      expect(args).toEqual({ provider: "grok" });
      disconnected = true;
      return;
    }
    if (command === "open_ai_provider") {
      expect(args).toEqual({ provider: "grok", signIn: true });
      if (fail) throw new Error("Sign-in failed.");
      disconnected = false;
      return;
    }
    throw new Error(command);
  });
  render(<SubscriptionProviders />);
  const card = (name: string) =>
    within(screen.getByRole("heading", { name }).closest("section")!);
  const grok = card("Grok");
  fireEvent.click(await grok.findByText("Disconnect"));
  expect(await grok.findByText("Disconnected from Foldory")).toBeVisible();
  expect(card("Cursor").getByText("Signed in")).toBeVisible();
  expect(grok.queryByText("Example")).toBeNull();
  fireEvent.click(grok.getByText("Reconnect"));
  expect(await grok.findByText("Signed in")).toBeVisible();
  expect(grok.getByText("Example")).toBeInTheDocument();
  fail = true;
  fireEvent.click(grok.getByText("Reauthenticate"));
  expect(await grok.findByRole("alert")).toHaveTextContent("Sign-in failed.");
});
