import AppSelect from "./components/AppSelect";
import projectManagerIcon from "./assets/reflect-fold-app.svg";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type CSSProperties,
} from "react";
import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Info,
  LayoutDashboard,
  LoaderCircle,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  X,
  EyeOff,
  Eye,
} from "lucide-react";
import { api, desktop } from "./api";
import type { Bootstrap, Project, ProjectPatch, SearchResult } from "./types";
import { matchesProject, messageOf, projectName, relativeTime } from "./utils";
import { beforeNavigate } from "./navigation";
import { useStoredBoolean } from "./useStoredState";
import { integrationsApi } from "./integrations/api";
import type { Integration, IntegrationManifest } from "./integrations/types";
import { useChatScope, useRunningChatProjects } from "./useChatScope";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  CreateProject,
  EditProject,
  RenameProject,
} from "./components/ProjectDialogs";
import ProjectContextMenu, {
  type ProjectMenuAnchor,
} from "./components/ProjectContextMenu";
import FileSearch from "./components/FileSearch";
import SidebarFolderSearch from "./components/SidebarFolderSearch";
import SidebarProjectSources from "./components/SidebarProjectSources";
import ContextMenus from "./components/ContextMenus";
import PanelResizeHandle, {
  usePanelWidth,
} from "./components/PanelResizeHandle";
import UpdateDialog from "./components/UpdateDialog";
import { useAppDialog } from "./components/AppDialog";
import {
  fileWindows,
  listenToFileWindow,
  sharedFileDocuments,
  type FileWindowTarget,
} from "./fileWindows";
const Workspace = lazy(() => import("./components/Workspace"));
const Settings = lazy(() => import("./components/Settings"));
const Onboarding = lazy(() => import("./components/Onboarding"));
const Assistant = lazy(() => import("./components/Assistant"));
const IntegrationWorkspace = lazy(
  () => import("./integrations/IntegrationWorkspace"),
);
type View =
  "dashboard" | "project" | "settings" | "search" | "assistant" | "integration";
type SidebarPanel = "home" | "all" | "recent";

function RecentProjectsGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 5.5h5l2 2.5h11v11H3z" />
      <path d="M10 12l-2 2 2 2m-2-2h6.5a2 2 0 0 0 0-4H13" />
    </svg>
  );
}

function AllProjectsGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 5h4.8l1.8 2.2H21V16h-3.5" />
      <path d="M3 8h4.8l1.8 2.2h7.9V19H3z" />
    </svg>
  );
}
const empty: Bootstrap = {
  sources: [],
  projects: [],
  templates: [],
  settings: {
    tools: [],
    aiBaseUrl: "http://localhost:1234/v1",
    aiModel: "",
    aiHasKey: false,
    scanIntervalSeconds: 60,
  },
  indexStatus: {
    running: false,
    files: 0,
    projects: 0,
    lastIndexed: 0,
    message: "",
  },
};

export default function App() {
  const dialog = useAppDialog();
  const [data, setData] = useState<Bootstrap>(empty);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("dashboard");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const searchingSidebar = Boolean(filter.trim());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [create, setCreate] = useState(false);
  const [onboarding, setOnboarding] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<string | null>(null);
  const [editing, setEditing] = useState<Project | null>(null);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [contextAnchor, setContextAnchor] = useState<ProjectMenuAnchor | null>(
    null,
  );
  const [showHidden, setShowHidden] = useState(false);
  const [sourceFilter, setSourceFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [scanning, setScanning] = useState(false);
  const [openFile, setOpenFile] = useState<{
    path: string;
    token: number;
    directory?: boolean;
    returnLabel?: string;
  }>();
  const [collapsed, setCollapsed] = useState(false);
  const [workspacesFolded, setWorkspacesFolded] = useStoredBoolean(
    "foldory.workspaces-folded",
  );
  const [sourceView, setSourceView] = useStoredBoolean("foldory.source-view");
  const [sidebarPanel, setSidebarPanel] = useState<SidebarPanel>("home");
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [integrationCatalog, setIntegrationCatalog] = useState<
    IntegrationManifest[]
  >([]);
  const [integrationId, setIntegrationId] = useState<string | null>(null);
  const [integrationError, setIntegrationError] = useState("");
  const refreshIntegrations = useCallback(async () => {
    const [items, providers] = await Promise.all([
      integrationsApi.list(),
      integrationsApi.catalog(),
    ]);
    setIntegrations(items);
    setIntegrationCatalog(providers);
    setIntegrationError("");
  }, []);
  useEffect(() => {
    if (desktop)
      void refreshIntegrations().catch((e) =>
        setIntegrationError(messageOf(e)),
      );
  }, [refreshIntegrations]);
  const workspaceIntegrations = integrations.filter(
    (item) =>
      item.enabled &&
      integrationCatalog.some(
        (provider) =>
          provider.id === item.providerId &&
          provider.capabilities.includes("workspace"),
      ),
  );
  const activeIntegration = workspaceIntegrations.find(
    (item) => item.id === integrationId,
  );
  const [sidebarWidth, setSidebarWidth] = usePanelWidth(
    "foldory.sidebar-width",
    267,
  );
  const globalAssistant = useChatScope(null);
  const runningProjects = useRunningChatProjects();
  const globalPending = globalAssistant.chats.some((chat) => chat.pending);
  const sidebarSearch = useRef<HTMLInputElement>(null);
  const libraryScroll = useRef<HTMLDivElement>(null);
  const [revealedProject, setRevealedProject] = useState<Pick<
    Project,
    "id" | "sourceId"
  > | null>(null);
  const pendingReveal = useRef<string | null>(null);
  const [libraryScrollEdges, setLibraryScrollEdges] = useState({
    overflow: false,
    scrolled: false,
    atEnd: true,
  });
  const focusRevealedProject = useCallback(
    (target: HTMLButtonElement | null) => {
      if (!target) return;
      const frame = requestAnimationFrame(() => {
        const scroller = libraryScroll.current;
        if (!scroller || pendingReveal.current !== target.dataset.projectId)
          return;
        pendingReveal.current = null;
        const row = target.getBoundingClientRect();
        const top =
          scroller.scrollTop +
          row.top -
          scroller.getBoundingClientRect().top -
          (scroller.clientHeight - row.height) / 2;
        scroller.scrollTo({ top: Math.max(0, top) });
        target.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    },
    [],
  );
  const measureLibraryScroll = useCallback(() => {
    const library = libraryScroll.current;
    if (!library) return;
    const next = {
      overflow: library.scrollHeight > library.clientHeight + 1,
      scrolled: library.scrollTop > 1,
      atEnd:
        library.scrollTop + library.clientHeight >= library.scrollHeight - 1,
    };
    setLibraryScrollEdges((current) =>
      Object.keys(next).every(
        (key) =>
          current[key as keyof typeof current] ===
          next[key as keyof typeof next],
      )
        ? current
        : next,
    );
  }, []);
  const onError = useCallback((message: string) => setError(message), []);
  const refresh = useCallback(async () => {
    const next = await api.bootstrap();
    setData(next);
  }, []);
  useEffect(() => {
    let disposed = false;
    api
      .bootstrap()
      .then((next) => {
        if (disposed) return;
        setData(next);
        if (next.settings.onboardingCompleted === false) setOnboarding(true);
        if (desktop && next.settings.autoCheckForUpdates) {
          void api
            .checkForUpdate()
            .then((version) => {
              if (!disposed) setAvailableUpdate(version);
            })
            .catch(() => {
              // An offline or unavailable download site should not interrupt startup.
            });
        }
      })
      .catch((error) => {
        if (!disposed) setError(messageOf(error));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [refresh]);
  useEffect(() => {
    const library = libraryScroll.current;
    if (!library) return;
    const resize = new ResizeObserver(measureLibraryScroll);
    resize.observe(library);
    const mutation = new MutationObserver(measureLibraryScroll);
    mutation.observe(library, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    library.addEventListener("scroll", measureLibraryScroll, {
      passive: true,
    });
    measureLibraryScroll();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      library.removeEventListener("scroll", measureLibraryScroll);
    };
  }, [loading, measureLibraryScroll]);
  useEffect(() => {
    if (!desktop) return;
    const timer = setInterval(() => {
      refresh().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const cleanup: (() => void)[] = [];
    let closing = false;
    void listen("library-changed", () => {
      void refresh().catch((error) => onError(messageOf(error)));
    }).then((stop) => {
      if (disposed) stop();
      else cleanup.push(stop);
    });
    void listen<string>("maintenance-error", (event) =>
      onError(event.payload),
    ).then((stop) => {
      if (disposed) stop();
      else cleanup.push(stop);
    });
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        if (closing) return;
        closing = true;
        let closingRoot: HTMLElement | null = null;
        try {
          if (sharedFileDocuments) {
            const count = await fileWindows.count();
            if (
              count &&
              !(await dialog.confirm({
                title: "Close Foldory and its file windows?",
                message: `Foldory will save open edits and close ${count} separate file ${count === 1 ? "window" : "windows"}.`,
                confirmLabel: "Close Foldory",
              }))
            ) {
              closing = false;
              return;
            }
            closingRoot = document.getElementById("root");
            if (closingRoot) closingRoot.inert = true;
          }
          await beforeNavigate();
          if (sharedFileDocuments) await fileWindows.flush(true);
          await getCurrentWindow().destroy();
        } catch (error) {
          if (closingRoot) closingRoot.inert = false;
          onError(messageOf(error));
          closing = false;
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else cleanup.push(stop);
      });
    return () => {
      disposed = true;
      cleanup.forEach((stop) => stop());
    };
  }, [refresh, onError, dialog]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  const mergeProject = useCallback(
    (project: Project) =>
      setData((previous) => ({
        ...previous,
        projects: previous.projects.some((item) => item.id === project.id)
          ? previous.projects.map((item) =>
              item.id === project.id ? project : item,
            )
          : [...previous.projects, project],
      })),
    [],
  );
  const navigate = useCallback(
    async (target: View) => {
      try {
        await beforeNavigate();
        setView(target);
        setError("");
      } catch (error) {
        onError(messageOf(error));
      }
    },
    [onError],
  );
  async function openIntegration(id: string) {
    try {
      await beforeNavigate();
      setIntegrationId(id);
      setView("integration");
      setError("");
    } catch (error) {
      onError(messageOf(error));
    }
  }
  const selectProject = useCallback(
    async (
      project: Project,
      file?: string,
      directory = false,
      returnLabel?: string,
    ) => {
      try {
        await beforeNavigate();
        if (!project.available)
          throw new Error(
            "This project is offline. Reconnect its drive and refresh your sources.",
          );
        const touched = await api.touchProject(project.id);
        mergeProject(touched);
        setSelectedId(project.id);
        setOpenFile(
          file !== undefined
            ? { path: file, directory, token: Date.now(), returnLabel }
            : undefined,
        );
        setView("project");
        setError("");
        return true;
      } catch (error) {
        onError(messageOf(error));
        return false;
      }
    },
    [mergeProject, onError],
  );
  useEffect(() => {
    if (!sharedFileDocuments) return;
    let disposed = false;
    const cleanup: (() => void)[] = [];
    for (const listener of [
      listenToFileWindow<string>("file-window-error", (event) =>
        onError(event.payload),
      ),
      listenToFileWindow<[FileWindowTarget, string]>(
        "file-window-return",
        async ({ payload: [target, label] }) => {
          try {
            const project = data.projects.find(
              (candidate) => candidate.id === target.projectId,
            );
            if (
              !project ||
              !(await selectProject(project, target.path, false, label))
            )
              await fileWindows.returned(label, false);
          } catch (cause) {
            onError(messageOf(cause));
          }
        },
      ),
    ])
      void listener
        .then((stop) => {
          if (disposed) stop();
          else cleanup.push(stop);
        })
        .catch((cause) => onError(messageOf(cause)));
    return () => {
      disposed = true;
      cleanup.forEach((stop) => stop());
    };
  }, [data.projects, selectProject, onError]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        void navigate("search");
      }
      if (event.key.toLowerCase() === "p" && event.shiftKey) {
        event.preventDefault();
        sidebarSearch.current?.focus();
      }
      if (event.key.toLowerCase() === "n" && event.shiftKey) {
        event.preventDefault();
        setCreate(true);
      }
      if (event.key === ",") {
        event.preventDefault();
        void navigate("settings");
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [navigate]);
  const filtered = useMemo(
    () =>
      data.projects
        .filter(
          (project) =>
            (showHidden || !project.hidden) &&
            (!sourceFilter || project.sourceId === sourceFilter) &&
            matchesProject(project, filter),
        )
        .sort((a, b) =>
          sort === "name"
            ? projectName(a).localeCompare(projectName(b))
            : sort === "modified"
              ? b.modifiedAt - a.modifiedAt
              : b.lastOpened - a.lastOpened ||
                projectName(a).localeCompare(projectName(b)),
        ),
    [data.projects, filter, showHidden, sourceFilter, sort],
  );
  const sidebarProjects = useMemo(
    () =>
      data.projects
        .filter((project) => !project.hidden)
        .sort((a, b) => projectName(a).localeCompare(projectName(b))),
    [data.projects],
  );
  const pinned = sidebarProjects.filter(
    (project) => project.pinned && matchesProject(project, filter),
  );
  const backgroundProjects = sidebarProjects.filter(
    (project) => !project.pinned && runningProjects.has(project.id),
  );
  const recent = useMemo(
    () =>
      sidebarProjects
        .filter((project) => project.lastOpened > 0)
        .sort((a, b) => b.lastOpened - a.lastOpened)
        .slice(0, 50),
    [sidebarProjects],
  );
  const selected = data.projects.find((project) => project.id === selectedId);
  const connectedSources = data.sources.filter(
    (source) => source.connected !== false,
  );
  async function update(project: Project, patch: ProjectPatch) {
    try {
      mergeProject(await api.updateProject(project.id, patch));
    } catch (error) {
      onError(messageOf(error));
    }
  }
  async function scan() {
    setScanning(true);
    try {
      setData(await api.scanSources());
      setNotice("Sources refreshed");
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setScanning(false);
    }
  }
  async function launch(
    project: Project,
    tool: string,
    path: string | null = null,
  ) {
    try {
      await api.launchTool(project.id, tool, path);
      setNotice("Opened in your desktop app");
    } catch (error) {
      onError(messageOf(error));
    }
  }
  async function created(project: Project) {
    mergeProject(project);
    setCreate(false);
    await refresh().catch(() => {});
    await selectProject(project);
    setNotice("Project created");
  }
  function openResult(result: SearchResult) {
    const project = data.projects.find((item) => item.id === result.projectId);
    if (project) void selectProject(project, result.path, result.directory);
  }
  function showProjectMenu(
    project: Project,
    event: ReactMouseEvent<HTMLElement>,
    {
      fromButton,
      folderPath,
      fromPinned,
    }: {
      fromButton?: boolean;
      folderPath?: string;
      fromPinned?: boolean;
    } = {},
  ) {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setContextAnchor({
      projectId: project.id,
      folderPath,
      fromPinned,
      x:
        fromButton || (!event.clientX && !event.clientY)
          ? rect.left
          : event.clientX,
      y:
        fromButton || (!event.clientX && !event.clientY)
          ? rect.bottom + 4
          : event.clientY,
      trigger:
        event.currentTarget instanceof HTMLButtonElement
          ? event.currentTarget
          : (event.currentTarget.querySelector<HTMLElement>(
              ".folder-match-open",
            ) ?? event.currentTarget),
    });
  }
  const contextProject =
    contextAnchor &&
    data.projects.find((project) => project.id === contextAnchor.projectId);
  const renderProject = (
    project: Project,
    location: "pinned" | "recent" | "library" | "running",
  ) => {
    const isLibraryRow = location === "library";
    const isRevealed = isLibraryRow && revealedProject?.id === project.id;
    const isActive = selectedId === project.id && view === "project";
    return (
      <button
        key={project.id}
        ref={isRevealed ? focusRevealedProject : undefined}
        data-project-id={isLibraryRow ? project.id : undefined}
        title={
          runningProjects.has(project.id)
            ? `Assistant running · ${project.path}`
            : project.path
        }
        aria-haspopup="menu"
        className={`sidebar-project${isActive ? " active" : ""}${isRevealed ? " revealed" : ""}`}
        onClick={() => {
          setRevealedProject(null);
          void selectProject(project);
        }}
        onContextMenu={(event) =>
          showProjectMenu(project, event, { fromPinned: location === "pinned" })
        }
        onKeyDown={(event) => {
          if (
            event.key !== "ContextMenu" &&
            !(event.shiftKey && event.key === "F10")
          )
            return;
          event.preventDefault();
          event.currentTarget.dispatchEvent(
            new window.MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
            }),
          );
        }}
      >
        <Folder size={16} style={{ color: project.color }} />
        <span>{projectName(project)}</span>
        {runningProjects.has(project.id) && (
          <LoaderCircle
            size={14}
            className="spin project-chat-running"
            aria-hidden="true"
          />
        )}
        {!project.available && <Circle size={7} className="offline-dot" />}
      </button>
    );
  };

  function openSidebarPanel(panel: SidebarPanel) {
    setCollapsed(false);
    setRevealedProject(null);
    setSidebarPanel(panel);
    if (panel !== "home") setFilter("");
  }

  function showProjectsHome() {
    openSidebarPanel("home");
    void navigate("dashboard");
  }

  function revealLibraryProject(project: Project) {
    openSidebarPanel("all");
    pendingReveal.current = project.id;
    setRevealedProject({ id: project.id, sourceId: project.sourceId });
  }

  const content = (
    <div
      className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <nav className="app-rail" aria-label="Main navigation">
        <button
          className="brand-mark"
          aria-label="Foldory home"
          title="Foldory"
          onClick={showProjectsHome}
        >
          <img src={projectManagerIcon} alt="" />
        </button>
        <div className="rail-links">
          <button
            className={`rail-button ${sidebarPanel === "home" && (view === "dashboard" || view === "project" || view === "integration") ? "active" : ""}`}
            title="Projects"
            aria-label="Projects dashboard"
            onClick={showProjectsHome}
          >
            <LayoutDashboard size={20} />
          </button>
          <button
            className={`rail-button ${sidebarPanel === "recent" && !searchingSidebar ? "active" : ""}`}
            title="Recently opened"
            aria-label="Recently opened"
            aria-pressed={sidebarPanel === "recent" && !searchingSidebar}
            onClick={() => openSidebarPanel("recent")}
          >
            <RecentProjectsGlyph />
          </button>
          <button
            className={`rail-button ${sidebarPanel === "all" && !searchingSidebar ? "active" : ""}`}
            title="All projects"
            aria-label="All projects"
            aria-pressed={sidebarPanel === "all" && !searchingSidebar}
            onClick={() => openSidebarPanel("all")}
          >
            <AllProjectsGlyph />
          </button>
          <button
            className={`rail-button ${view === "search" ? "active" : ""}`}
            title="Find files (Ctrl K)"
            aria-label="Find files"
            onClick={() => void navigate("search")}
          >
            <Search size={20} />
          </button>
          <button
            className={`rail-button ${view === "assistant" ? "active" : ""} ${globalPending ? "assistant-running" : ""}`}
            title={
              globalPending
                ? "Global Assistant · Waiting for response"
                : "Global Assistant"
            }
            aria-label="Global Assistant"
            aria-current={view === "assistant" ? "page" : undefined}
            onClick={() => void navigate("assistant")}
          >
            {globalPending ? (
              <LoaderCircle size={20} className="spin" />
            ) : (
              <Sparkles size={20} />
            )}
          </button>
        </div>
        <div className="rail-bottom">
          <button
            className={`rail-button ${view === "settings" ? "active" : ""}`}
            title="Settings (Ctrl ,)"
            aria-label="Settings"
            onClick={() => void navigate("settings")}
          >
            <SettingsIcon size={20} />
          </button>
          <div className="local-avatar" title="Local workspace">
            <HardDrive size={16} />
          </div>
        </div>
      </nav>
      <aside
        id="project-library"
        className="project-sidebar"
        aria-label="Project library"
      >
        <div className="sidebar-brand">
          <span>
            Foldory <span className="version-label">v1</span>
          </span>
          <button
            className="icon-button"
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            onClick={() => setCollapsed(true)}
          >
            <PanelLeftClose size={17} />
          </button>
        </div>
        <div className="sidebar-search-row">
          <div className="search-input">
            <Search size={15} />
            <input
              ref={sidebarSearch}
              aria-label="Filter projects"
              placeholder="Find projects & folders…"
              value={filter}
              onChange={(event) => {
                setRevealedProject(null);
                setFilter(event.target.value);
              }}
            />
            {filter && (
              <button
                className="icon-button tiny"
                aria-label="Clear project filter"
                onClick={() => setFilter("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <button
            className="icon-button new-project-icon"
            title="New project (Ctrl Shift N)"
            aria-label="New project"
            onClick={() => setCreate(true)}
          >
            <Plus size={19} />
          </button>
        </div>
        <div
          className={`sidebar-body${searchingSidebar ? " sidebar-search-results" : ""}`}
        >
          <div
            className="sidebar-shortcuts"
            hidden={!searchingSidebar && sidebarPanel !== "home"}
          >
            {!!workspaceIntegrations.length && (
              <div className="sidebar-section integration-workspaces-nav">
                <button
                  className="sidebar-section-title sidebar-section-toggle"
                  aria-expanded={!workspacesFolded}
                  aria-controls="workspace-list"
                  onClick={() => setWorkspacesFolded(!workspacesFolded)}
                >
                  <span>Workspaces</span>
                  {workspacesFolded ? (
                    <ChevronRight size={13} />
                  ) : (
                    <ChevronDown size={13} />
                  )}
                </button>
                <div id="workspace-list" hidden={workspacesFolded}>
                  <button
                    className={`sidebar-project ${view === "dashboard" ? "active" : ""}`}
                    onClick={() => void navigate("dashboard")}
                  >
                    <LayoutDashboard size={16} />
                    <span>Your projects</span>
                  </button>
                  {workspaceIntegrations.map((item) => (
                    <button
                      key={item.id}
                      className={`sidebar-project ${view === "integration" && item.id === integrationId ? "active" : ""}`}
                      title={item.name}
                      onClick={() => void openIntegration(item.id)}
                    >
                      <LayoutDashboard size={16} />
                      <span>{item.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {integrationError && (
              <button
                className="sidebar-hint integration-retry"
                title={integrationError}
                onClick={() =>
                  void refreshIntegrations().catch((e) =>
                    setIntegrationError(messageOf(e)),
                  )
                }
              >
                Integrations unavailable · Retry
              </button>
            )}
            {!searchingSidebar && backgroundProjects.length > 0 && (
              <div className="sidebar-section sidebar-running">
                <div className="sidebar-section-title">Assistant running</div>
                {backgroundProjects.map((project) =>
                  renderProject(project, "running"),
                )}
              </div>
            )}
            <div className="sidebar-section sidebar-pinned">
              <div className="sidebar-section-title">
                <span>Pinned</span>
              </div>
              <div
                id="pinned-projects-list"
                className="sidebar-pinned-list sidebar-scroll"
              >
                {pinned.length ? (
                  pinned.map((project) => renderProject(project, "pinned"))
                ) : (
                  <p className="sidebar-hint">
                    {searchingSidebar
                      ? "No pinned projects match."
                      : "Keep your favourites close."}
                  </p>
                )}
              </div>
            </div>
          </div>
          {!searchingSidebar && sidebarPanel === "recent" && (
            <section
              className="sidebar-library-pane"
              aria-label="Recently opened projects"
            >
              <div className="sidebar-section-title recent-panel-heading">
                <span>Recently opened</span>
              </div>
              <div
                id="recent-projects-list"
                className="sidebar-scroll sidebar-recent-list"
              >
                {recent.length ? (
                  recent.map((project) => renderProject(project, "recent"))
                ) : (
                  <p className="sidebar-hint">Your recent work appears here.</p>
                )}
              </div>
            </section>
          )}
          <div
            className="sidebar-library-pane"
            hidden={!searchingSidebar && sidebarPanel !== "all"}
          >
            {!searchingSidebar && (
              <div className="all-projects-heading">
                <div className="sidebar-section-title">
                  <span>All projects</span>
                  <span className="sidebar-section-count">
                    {sidebarProjects.length}
                  </span>
                </div>
                <button
                  className="icon-button source-view-toggle"
                  aria-label="Source view"
                  aria-pressed={sourceView}
                  aria-controls="all-projects-list"
                  title={`Source view · ${sourceView ? "Show flat list" : "Group projects by source"}`}
                  onClick={() => setSourceView(!sourceView)}
                >
                  <Info size={14} />
                </button>
              </div>
            )}
            <div
              className={`sidebar-scroll-frame sidebar-projects-frame${libraryScrollEdges.scrolled ? " can-scroll-up" : ""}${libraryScrollEdges.overflow && !libraryScrollEdges.atEnd ? " can-scroll-down" : ""}`}
            >
              <div
                ref={libraryScroll}
                className="sidebar-scroll sidebar-projects-scroll"
              >
                {searchingSidebar ? (
                  <SidebarFolderSearch
                    query={filter}
                    projects={data.projects}
                    indexStatus={data.indexStatus}
                    onOpen={openResult}
                    onContextMenu={(result, event) => {
                      const project = data.projects.find(
                        (item) => item.id === result.projectId,
                      );
                      if (project)
                        showProjectMenu(project, event, {
                          folderPath: result.path,
                        });
                    }}
                  />
                ) : (
                  <div className="sidebar-section library-section">
                    <div id="all-projects-list">
                      {sourceView ? (
                        <SidebarProjectSources
                          sources={connectedSources}
                          projects={sidebarProjects}
                          revealSourceId={revealedProject?.sourceId}
                          renderProject={(project) =>
                            renderProject(project, "library")
                          }
                        />
                      ) : (
                        sidebarProjects.map((project) =>
                          renderProject(project, "library"),
                        )
                      )}
                      {!sidebarProjects.length &&
                        !(sourceView && connectedSources.length) && (
                          <p className="sidebar-hint">
                            Add a source to get started.
                          </p>
                        )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="sidebar-footer">
          <span
            className={`status-dot ${data.indexStatus.running ? "working" : ""}`}
          />
          <span>
            {data.indexStatus.running
              ? "Indexing your workspace…"
              : "Local workspace"}
          </span>
          <span className="sidebar-file-count">
            {data.indexStatus.files.toLocaleString()} files
          </span>
        </div>
        {!collapsed && (
          <PanelResizeHandle
            width={sidebarWidth}
            onResize={setSidebarWidth}
            label="Resize project library"
            controls="project-library"
          />
        )}
      </aside>
      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">
            {collapsed && (
              <button
                className="icon-button"
                title="Expand sidebar"
                aria-label="Expand sidebar"
                onClick={() => setCollapsed(false)}
              >
                <PanelLeftOpen size={18} />
              </button>
            )}
            <button onClick={() => void navigate("dashboard")}>
              Workspace
            </button>
            <span>/</span>
            <strong>
              {view === "project" && selected
                ? projectName(selected)
                : view === "settings"
                  ? "Settings"
                  : view === "search"
                    ? "Search"
                    : view === "assistant"
                      ? "Assistant"
                      : view === "integration" && activeIntegration
                        ? activeIntegration.name
                        : "Projects"}
            </strong>
          </div>
          <div className="topbar-actions">
            <span className="local-label">
              <span className="status-dot" />
              On your computer
            </span>
            <button
              className="icon-button"
              title="Refresh sources"
              aria-label="Refresh sources"
              onClick={() => void scan()}
              disabled={scanning}
            >
              <RefreshCw size={16} className={scanning ? "spin" : ""} />
            </button>
          </div>
        </header>
        {error && (
          <div className="error-banner" role="alert">
            <AlertCircle size={17} />
            <span>{error}</span>
            <button
              className="icon-button"
              title="Dismiss error"
              aria-label="Dismiss error"
              onClick={() => setError("")}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {!desktop && (
          <div className="browser-banner">
            Desktop features require the native app. From the app folder, run{" "}
            <code>npm run tauri dev</code>.
          </div>
        )}
        {loading ? (
          <div className="loading-state">
            <LoaderCircle size={25} className="spin" />
            <p>Opening your workspace…</p>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="loading-state">
                <LoaderCircle className="spin" />
              </div>
            }
          >
            {view === "settings" ? (
              <Settings
                data={data}
                onRefresh={refresh}
                onError={onError}
                onIntegrationsChanged={refreshIntegrations}
                onOpenIntegration={(id) => void openIntegration(id)}
                onRunOnboarding={() => setOnboarding(true)}
              />
            ) : view === "integration" && activeIntegration ? (
              <IntegrationWorkspace
                key={activeIntegration.id}
                integration={activeIntegration}
                projects={data.projects}
                onOpenProject={(project) => void selectProject(project)}
              />
            ) : view === "assistant" ? (
              <Assistant
                scope={globalAssistant}
                projects={data.projects}
                settings={data.settings}
                onError={onError}
              />
            ) : view === "search" ? (
              <FileSearch
                data={data}
                selectedId={selectedId}
                onOpen={openResult}
                onRefresh={refresh}
                onError={onError}
              />
            ) : view === "project" && selected ? (
              <Workspace
                key={selected.id}
                project={selected}
                settings={data.settings}
                openFile={openFile}
                onError={onError}
                onProjectChange={mergeProject}
                onProjectContextMenu={(event) =>
                  showProjectMenu(selected, event)
                }
              />
            ) : (
              <div className="page dashboard">
                <header className="workspace-page-heading dashboard-workspace-heading">
                  <div>
                    <div className="eyebrow">
                      A LITTLE ORDER. A LOT OF POSSIBILITIES.
                    </div>
                    <h1>
                      Your projects<span className="heading-dot">.</span>
                    </h1>
                    <p className="muted">
                      Everything you’re working on, within reach.
                    </p>
                  </div>
                  <button
                    className="button primary"
                    onClick={() => setCreate(true)}
                  >
                    <Plus size={16} />
                    New project
                  </button>
                </header>
                <div className="workspace-page-toolbar workspace-stats">
                  <div>
                    <FolderOpen size={17} />
                    <strong>
                      {
                        data.projects.filter((project) => !project.hidden)
                          .length
                      }
                    </strong>
                    <span>projects</span>
                  </div>
                  <div>
                    <HardDrive size={17} />
                    <strong>{connectedSources.length}</strong>
                    <span>sources</span>
                  </div>
                  <div>
                    <Pin size={16} />
                    <strong>
                      {
                        data.projects.filter(
                          (project) => project.pinned && !project.hidden,
                        ).length
                      }
                    </strong>
                    <span>pinned</span>
                  </div>
                  <button
                    className="stats-search"
                    onClick={() => void navigate("search")}
                  >
                    <Search size={15} />
                    <span>Search inside your projects</span>
                    <kbd>Ctrl K</kbd>
                  </button>
                </div>
                {connectedSources.length === 0 ? (
                  <div className="onboarding card">
                    <div className="onboarding-art">
                      <FolderOpen size={44} strokeWidth={1} />
                      <span className="art-plus">
                        <Plus size={16} />
                      </span>
                    </div>
                    <span className="eyebrow">WELCOME TO YOUR WORKSPACE</span>
                    <h2>Good work starts with a clear desk.</h2>
                    <p>
                      {data.sources.length
                        ? "Reconnect a saved source to bring its projects back into your active library."
                        : "Connect a folder where your projects live. Foldory finds each project inside, so you can get straight to work."}
                    </p>
                    <button
                      className="button primary"
                      onClick={() => void navigate("settings")}
                    >
                      <FolderPlus size={16} />
                      {data.sources.length
                        ? "Manage saved sources"
                        : "Add your first source"}
                      <ArrowUpRight size={15} />
                    </button>
                    <div className="onboarding-footnote">
                      <HardDrive size={13} />
                      Your files stay right where they are.
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="library-toolbar">
                      <div className="library-title">
                        <h2>Project library</h2>
                        <span className="badge">{filtered.length}</span>
                      </div>
                      <div className="library-controls">
                        <AppSelect
                          title="Filter by source"
                          aria-label="Filter by source"
                          value={sourceFilter}
                          onChange={setSourceFilter}
                          searchable
                          compact
                          options={[
                            { value: "", label: "All sources" },
                            ...connectedSources.map((source) => ({
                              value: source.id,
                              label: source.name,
                              keywords: source.path,
                            })),
                          ]}
                        />
                        <button
                          className={`button subtle ${showHidden ? "selected" : ""}`}
                          title="Include hidden projects"
                          aria-pressed={showHidden}
                          onClick={() => setShowHidden((value) => !value)}
                        >
                          {showHidden ? (
                            <Eye size={14} />
                          ) : (
                            <EyeOff size={14} />
                          )}
                          Hidden
                        </button>
                        <div className="sort-select">
                          <AppSelect
                            aria-label="Sort projects"
                            value={sort}
                            onChange={setSort}
                            searchable={false}
                            compact
                            options={[
                              { value: "recent", label: "Recently opened" },
                              { value: "name", label: "Name" },
                              { value: "modified", label: "Last updated" },
                            ]}
                          />
                          <ArrowDownWideNarrow
                            size={14}
                            className="mr-2"
                            style={{ marginLeft: "8px" }}
                          />
                        </div>
                      </div>
                    </div>
                    <div
                      className="project-table"
                      role="region"
                      aria-label="Project list"
                      tabIndex={0}
                    >
                      <div className="project-table-heading">
                        <span>NAME</span>
                        <span>CLIENT / TAGS</span>
                        <span>LAST OPENED</span>
                        <span />
                      </div>
                      {filtered.map((project) => (
                        <div
                          className={`project-table-row ${project.hidden ? "hidden-project" : ""}`}
                          key={project.id}
                          tabIndex={-1}
                          onContextMenu={(event) =>
                            showProjectMenu(project, event)
                          }
                        >
                          <button
                            className="project-main"
                            onClick={() => void selectProject(project)}
                          >
                            <span
                              className="project-folder-icon"
                              style={{
                                color: project.color,
                                backgroundColor: `${project.color}12`,
                              }}
                            >
                              <Folder size={21} strokeWidth={1.5} />
                            </span>
                            <span>
                              <strong>
                                {projectName(project)}
                                {!project.available && (
                                  <span className="badge offline">Offline</span>
                                )}
                                {project.hidden && <EyeOff size={12} />}
                              </strong>
                              <small title={project.path}>{project.path}</small>
                            </span>
                          </button>
                          <div className="project-client">
                            <span>
                              {project.client || (
                                <span className="muted">—</span>
                              )}
                            </span>
                            <div>
                              {project.tags.slice(0, 2).map((tag) => (
                                <span className="tag" key={tag}>
                                  {tag}
                                </span>
                              ))}
                              {project.tags.length > 2 && (
                                <span className="muted">
                                  +{project.tags.length - 2}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="project-last-opened">
                            {relativeTime(project.lastOpened)}
                          </span>
                          <div className="project-actions">
                            <button
                              className={`icon-button ${project.pinned ? "pinned" : ""}`}
                              title={
                                project.pinned ? "Unpin project" : "Pin project"
                              }
                              aria-label={`${project.pinned ? "Unpin" : "Pin"} ${projectName(project)}`}
                              onClick={() =>
                                void update(project, {
                                  pinned: !project.pinned,
                                })
                              }
                            >
                              <Pin size={15} />
                            </button>
                            <button
                              className="icon-button"
                              aria-label={`Actions for ${projectName(project)}`}
                              aria-haspopup="menu"
                              aria-expanded={
                                contextAnchor?.projectId === project.id
                              }
                              title="Project actions"
                              onClick={(event) =>
                                showProjectMenu(project, event, {
                                  fromButton: true,
                                })
                              }
                            >
                              <MoreHorizontal size={18} />
                            </button>
                          </div>
                        </div>
                      ))}
                      {!filtered.length && (
                        <div className="empty-state">
                          <Search size={26} />
                          <h2>
                            {filter || sourceFilter
                              ? "No projects match"
                              : "Room for your next idea"}
                          </h2>
                          <p>
                            {filter || sourceFilter
                              ? "Try another search or change your filters."
                              : "Create a project or refresh your sources to discover existing folders."}
                          </p>
                          <button
                            className="button"
                            onClick={() => setCreate(true)}
                          >
                            <Plus size={15} />
                            New project
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="dashboard-footer">
                  <span>
                    <Sparkles size={13} />
                    Built for focus. Ready for what’s next.
                  </span>
                  <button
                    className="text-button"
                    onClick={() => void navigate("settings")}
                  >
                    Manage workspace
                    <ChevronDown size={12} />
                  </button>
                </div>
              </div>
            )}
          </Suspense>
        )}
      </main>
      {availableUpdate && !onboarding && (
        <UpdateDialog
          version={availableUpdate}
          onClose={() => setAvailableUpdate(null)}
        />
      )}
      {onboarding && (
        <Suspense fallback={null}>
          <Onboarding
            data={data}
            onRefresh={refresh}
            onClose={() => setOnboarding(false)}
          />
        </Suspense>
      )}
      {create && (
        <CreateProject
          data={data}
          onClose={() => setCreate(false)}
          onCreated={(project) => void created(project)}
          onSettings={() => {
            setCreate(false);
            void navigate("settings");
          }}
        />
      )}
      {editing && (
        <EditProject
          project={editing}
          onClose={() => setEditing(null)}
          onSaved={(project) => {
            mergeProject(project);
            setEditing(null);
            setNotice("Project details saved");
          }}
        />
      )}
      {renaming && (
        <RenameProject
          project={renaming}
          onClose={() => setRenaming(null)}
          onSaved={(project) => {
            mergeProject(project);
            setRenaming(null);
            setNotice("Display label saved");
          }}
        />
      )}
      {contextAnchor && contextProject && (
        <ProjectContextMenu
          project={contextProject}
          settings={data.settings}
          anchor={contextAnchor}
          onClose={() => setContextAnchor(null)}
          onRename={() => setRenaming(contextProject)}
          onEdit={() => setEditing(contextProject)}
          onColor={(color) => void update(contextProject, { color })}
          onPin={() =>
            void update(contextProject, { pinned: !contextProject.pinned })
          }
          onHide={() =>
            void update(contextProject, { hidden: !contextProject.hidden })
          }
          onShowInProjects={
            contextAnchor.fromPinned
              ? () => revealLibraryProject(contextProject)
              : undefined
          }
          onLaunch={(tool) =>
            void launch(contextProject, tool, contextAnchor.folderPath || null)
          }
          onOpenFolder={() =>
            void selectProject(
              contextProject,
              contextAnchor.folderPath ?? "",
              true,
            )
          }
          onCopyPath={() => {
            const path = [
              contextProject.path.replace(/[\\/]$/, ""),
              contextAnchor.folderPath?.replaceAll("/", "\\"),
            ]
              .filter(Boolean)
              .join("\\");
            void navigator.clipboard
              .writeText(path)
              .then(() => setNotice("Folder path copied"))
              .catch((error) => onError(messageOf(error)));
          }}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}
    </div>
  );
  return (
    <ContextMenus
      onError={onError}
      actions={[
        { label: "Find files", run: () => navigate("search") },
        { label: "New project…", run: () => setCreate(true) },
        { label: "Settings", run: () => navigate("settings") },
      ]}
    >
      {content}
    </ContextMenus>
  );
}
