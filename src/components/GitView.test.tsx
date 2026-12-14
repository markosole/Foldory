import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import type { GitInfo } from "../types";
import GitView from "./GitView";

vi.mock("../api", () => ({
  api: { gitRepositories: vi.fn(), gitInfo: vi.fn() },
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
});

const info: GitInfo = {
  available: true,
  isRepo: true,
  branch: "main",
  branches: ["refs/heads/main", "refs/remotes/origin/dev"],
  branchesLimited: false,
  changes: [
    { status: " M", path: "src/components/One.tsx", previousPath: null },
    {
      status: "R ",
      path: "src/components/Two.tsx",
      previousPath: "src/Old.tsx",
    },
  ],
  commits: [
    {
      hash: "a123456",
      author: "Example",
      date: "2026-03-10T09:00:00Z",
      subject: "Archive notes",
      message: "Archive notes\n\nMove notes into folders.",
    },
  ],
  message: "2 changed paths",
};

it("switches repositories and browses remote history without changing the working tree", async () => {
  const user = userEvent.setup();
  vi.mocked(api.gitRepositories).mockResolvedValue({
    paths: ["", "App"],
    partial: false,
  });
  vi.mocked(api.gitInfo)
    .mockResolvedValueOnce({ ...info, branch: "root", commits: [] })
    .mockResolvedValueOnce(info)
    .mockResolvedValueOnce({
      ...info,
      commits: [{ ...info.commits[0], subject: "Remote change" }],
    });
  render(<GitView projectId="p" projectName="Demo" />);
  expect(await screen.findByText("root")).toBeInTheDocument();
  expect(api.gitInfo).toHaveBeenCalledWith("p", "", undefined);
  await user.click(screen.getByRole("combobox", { name: "Repository" }));
  await user.click(screen.getByRole("option", { name: "App" }));
  const subject = await screen.findByText("Archive notes");
  expect(subject.closest("summary")).toHaveAttribute(
    "title",
    info.commits[0].message,
  );
  await user.click(subject);
  expect(screen.getByText(/Move notes into folders/)).toBeVisible();
  expect(screen.getByText("src/Old.tsx → Two.tsx")).toBeVisible();
  await user.click(screen.getByText("components"));
  expect(screen.getByText("One.tsx")).not.toBeVisible();
  await user.click(
    screen.getByRole("combobox", { name: "Commit history branch" }),
  );
  await user.click(screen.getByRole("option", { name: "origin/dev" }));
  expect(await screen.findByText("Remote change")).toBeVisible();
  expect(api.gitInfo).toHaveBeenLastCalledWith(
    "p",
    "App",
    "refs/remotes/origin/dev",
  );
  expect(screen.getByText("main")).toBeVisible();
});

it("discards stale responses and falls back when a repository disappears on refresh", async () => {
  const user = userEvent.setup();
  vi.mocked(api.gitRepositories)
    .mockResolvedValueOnce({ paths: ["App", "Web"], partial: false })
    .mockResolvedValueOnce({ paths: ["App"], partial: true });
  let finish!: (info: GitInfo) => void;
  vi.mocked(api.gitInfo)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("Cannot read Web"))
    .mockResolvedValueOnce(info);
  render(<GitView projectId="p" projectName="Demo" />);
  await user.click(await screen.findByRole("combobox", { name: "Repository" }));
  await user.click(screen.getByRole("option", { name: "Web" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Cannot read Web");
  await act(async () => finish(info));
  expect(screen.queryByText("main")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("main")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    "scan reached its limit",
  );
  expect(api.gitInfo).toHaveBeenLastCalledWith("p", "App", undefined);
});

it("reports empty projects without probing the parent repository", async () => {
  vi.mocked(api.gitRepositories).mockResolvedValue({
    paths: [],
    partial: false,
  });
  render(<GitView projectId="p" projectName="Demo" />);
  expect(await screen.findByText("No Git repository found")).toBeVisible();
  expect(api.gitInfo).not.toHaveBeenCalled();
});
