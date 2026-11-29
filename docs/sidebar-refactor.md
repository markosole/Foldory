# Project sidebar refactor

The Projects dashboard opens the sidebar with Workspaces and the full Pinned list. Pinned rows share a scrollable area, so every pinned project remains reachable at short window heights. The rail also has dedicated Recently opened and All projects buttons with separate folder-based icons.

## Navigation and search

- Selecting a Pinned row opens its project and leaves the sidebar in place. **Show in projects** appears in the context menu for Pinned rows. It opens All projects, scrolls to the corresponding row and highlights it without opening the project. In Source view, it expands the group that contains the project.
- All projects keeps its project count and the **Source view** info button. Source grouping and source folds use the existing preferences.
- Recently opened uses the existing project `lastOpened` timestamps. It displays up to 50 visible projects, newest first. Opening a project updates its position.
- The sidebar filter shows matching Pinned projects and the indexed projects and folders tree. Clearing the filter returns to the previous sidebar panel. Choosing **Show in projects** from a filtered Pinned row clears the filter so the project can be revealed in the library.

## Implementation

`src/App.tsx` controls the sidebar panel, filter, and reveal target. `src/components/ProjectContextMenu.tsx` renders the reveal action for Pinned rows. `src/components/SidebarProjectSources.tsx` expands the matching group by source ID. Once the target row mounts, its ref scrolls it into view and moves keyboard focus to it. The responsive shortcut previews, their dialogs, and the old section-fold controls were removed along with their handlers and styles.

## Verification

- `npm test` runs the frontend unit suite.
- `npm run test:e2e` runs the browser suite. Sidebar coverage includes short-window scrolling, the 50-project cap and recency order, search in both result sections, and keyboard reveal in a folded source group.
- `npm run build` and `npm run format:check` verify the frontend build and formatting.
