// Kept outside the application bundle so the parsed startup shell can be
// revealed without waiting for React and its dependencies.
const startupWindow = window.__TAURI__?.window.getCurrentWindow();
if (startupWindow?.label === "main") void startupWindow.show();
