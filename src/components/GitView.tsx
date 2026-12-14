import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  FileMinus2,
  FilePenLine,
  FilePlus2,
  FileQuestion,
  Folder,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  History,
  LoaderCircle,
  MoveRight,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { api } from "../api";
import type { GitChange, GitCommit, GitInfo, GitRepositories } from "../types";
import { messageOf } from "../utils";
import AppSelect from "./AppSelect";
import "./git-view.css";

type GitProps = { projectId: string; projectName: string };

export default function GitView({ projectId, projectName }: GitProps) {
  const [scan, setScan] = useState<GitRepositories | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const key = "foldory.git.repository." + projectId;
  const [preferred, setPreferred] = useState(() => {
    try {
      return sessionStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    let current = true;
    api.gitRepositories(projectId).then(
      (result) => {
        if (current) setScan(result);
      },
      (cause) => {
        if (current) setError(messageOf(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, refresh]);

  const selected = scan?.paths.includes(preferred) ? preferred : scan?.paths[0];
  const scanning = !scan && !error;
  return (
    <div className="git-view">
      <div className="section-heading">
        <div>
          <h2>Repository activity</h2>
          <p className="muted">
            {scan
              ? scan.paths.length === 1
                ? "1 repository"
                : scan.paths.length + " repositories"
              : "Git"}{" "}
            · Read only
          </p>
        </div>
        <button
          className="button"
          disabled={scanning}
          onClick={() => {
            setError("");
            setScan(null);
            setRefresh((version) => version + 1);
          }}
        >
          <RefreshCw size={14} className={scanning ? "spin" : ""} />
          Refresh
        </button>
      </div>
      {scan?.partial && (
        <p className="muted" role="status">
          Some folders were inaccessible or the scan reached its limit. Open a
          smaller project folder to narrow the search.
        </p>
      )}
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : scanning ? (
        <Loading label="Scanning project folders…" />
      ) : selected === undefined ? (
        <div className="empty-state">
          <FolderGit2 size={36} />
          <h3>No Git repository found</h3>
          <p>
            Foldory looks for repositories in this project and its subfolders.
            Parent repositories are outside the project.
          </p>
        </div>
      ) : (
        <>
          <AppSelect
            aria-label="Repository"
            icon={<FolderGit2 size={16} />}
            value={selected}
            options={(scan?.paths ?? []).map((path) => ({
              value: path,
              label: path || projectName + " (project root)",
              icon: <FolderGit2 size={15} />,
            }))}
            onChange={(path) => {
              setPreferred(path);
              try {
                sessionStorage.setItem(key, path);
              } catch {
                // Storage is optional for navigation.
              }
            }}
          />
          <Repository key={selected} projectId={projectId} path={selected} />
        </>
      )}
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="workspace-loading" role="status">
      <LoaderCircle size={18} className="spin" /> {label}
    </div>
  );
}

function Repository({ projectId, path }: { projectId: string; path: string }) {
  const [info, setInfo] = useState<GitInfo | null>(null);
  const [historyRef, setHistoryRef] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api.gitInfo(projectId, path, historyRef || undefined).then(
      (result) => {
        if (!current) return;
        setInfo(result);
        setLoading(false);
      },
      (cause) => {
        if (!current) return;
        setError(messageOf(cause));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, path, historyRef]);

  if (!info) {
    return error ? (
      <div className="inline-error" role="alert">
        {error}
      </div>
    ) : (
      <Loading label="Reading repository…" />
    );
  }
  if (!info.available || !info.isRepo) {
    return (
      <div className="empty-state">
        <GitBranch size={36} />
        <h3>
          {info.available ? "Cannot open repository" : "Git is unavailable"}
        </h3>
        <p>{info.message}</p>
      </div>
    );
  }

  return (
    <>
      <section className="git-working card">
        <div className="git-summary">
          <h3>
            <GitBranch size={16} /> {info.branch}
          </h3>
          <span>
            {!info.changes.length && <CheckCircle2 size={14} />}
            {info.message}
          </span>
        </div>
        {!!info.changes.length && <Changes changes={info.changes} />}
      </section>
      <section className="git-history">
        <div className="git-history-header">
          <h3>
            <History size={16} /> Recent commits
          </h3>
          <AppSelect
            compact
            aria-label="Commit history branch"
            value={historyRef}
            icon={<GitBranch size={14} />}
            options={[
              { value: "", label: info.branch + " (current)" },
              ...info.branches
                .filter((name) => name !== "refs/heads/" + info.branch)
                .map((name) => ({
                  value: name,
                  label: name.replace(/^refs\/(heads|remotes)\//, ""),
                  group: name.startsWith("refs/heads/") ? "Local" : "Remote",
                })),
            ]}
            onChange={(name) => {
              if (name === historyRef) return;
              setError("");
              setLoading(true);
              setHistoryRef(name);
            }}
          />
        </div>
        {info.branchesLimited && (
          <p className="muted">
            Showing the 200 most recently committed branches.
          </p>
        )}
        {error ? (
          <div className="inline-error" role="alert">
            {error}
          </div>
        ) : loading ? (
          <Loading label="Reading history…" />
        ) : !info.commits.length ? (
          <p className="muted">There are no commits yet.</p>
        ) : (
          info.commits.map((commit) => (
            <Commit key={commit.hash} commit={commit} />
          ))
        )}
      </section>
    </>
  );
}

function Commit({ commit }: { commit: GitCommit }) {
  const date = new Date(commit.date);
  return (
    <details className="commit-row">
      <summary title={commit.message}>
        <GitCommitHorizontal size={17} />
        <span>
          <strong>{commit.subject || "(No subject)"}</strong>
          <small>
            {commit.author} ·{" "}
            <time dateTime={commit.date} title={commit.date}>
              {Number.isNaN(date.getTime())
                ? commit.date
                : date.toLocaleDateString()}
            </time>
          </small>
        </span>
        <code>{commit.hash}</code>
        <ChevronRight className="git-toggle" size={14} />
      </summary>
      <p>{commit.message || "(Empty message)"}</p>
    </details>
  );
}

type ChangeTree = {
  folders: Map<string, ChangeTree>;
  files: { name: string; change: GitChange }[];
};

function changeTree(changes: GitChange[]) {
  const root: ChangeTree = { folders: new Map(), files: [] };
  for (const change of changes) {
    const parts = change.path.replace(/\/$/, "").split("/");
    let folder = root;
    // Keep deeply nested paths readable and avoid unbounded recursion.
    const depth = Math.min(12, parts.length - 1);
    for (const part of parts.slice(0, depth)) {
      let child = folder.folders.get(part);
      if (!child) {
        child = { folders: new Map(), files: [] };
        folder.folders.set(part, child);
      }
      folder = child;
    }
    folder.files.push({ name: parts.slice(depth).join("/"), change });
  }
  return root;
}

function Changes({ changes }: { changes: GitChange[] }) {
  const tree = useMemo(() => changeTree(changes), [changes]);
  return (
    <details className="git-changes" open>
      <summary>
        <ChevronRight className="git-toggle" size={14} /> Working tree
      </summary>
      <Tree tree={tree} />
    </details>
  );
}

function Tree({ tree }: { tree: ChangeTree }) {
  return (
    <div className="git-tree">
      {Array.from(tree.folders, ([name, child]) => (
        <details key={name} open>
          <summary>
            <ChevronRight className="git-toggle" size={13} />
            <Folder size={14} /> {name}
          </summary>
          <Tree tree={child} />
        </details>
      ))}
      {tree.files.map(({ change, name }) => (
        <FileChange key={change.path} change={change} name={name} />
      ))}
    </div>
  );
}

function changeType(status: string) {
  if (status.includes("U") || status === "AA" || status === "DD")
    return [TriangleAlert, "Conflict"] as const;
  if (status === "??") return [FileQuestion, "Untracked"] as const;
  if (status.includes("D")) return [FileMinus2, "Deleted"] as const;
  if (status.includes("R")) return [MoveRight, "Renamed"] as const;
  if (status.includes("A")) return [FilePlus2, "Added"] as const;
  if (status.includes("C")) return [FilePlus2, "Copied"] as const;
  return [FilePenLine, "Modified"] as const;
}

function FileChange({ change, name }: { change: GitChange; name: string }) {
  const [Icon, label] = change.path.endsWith("/")
    ? [Folder, "Untracked"]
    : changeType(change.status);
  const previous = change.previousPath ? change.previousPath + " → " : "";
  return (
    <div
      className="git-change"
      data-status={label}
      title={label + " · " + previous + change.path}
    >
      <Icon size={14} aria-label={label} />
      <span>
        {previous}
        {name}
      </span>
      <code>{change.status}</code>
    </div>
  );
}
