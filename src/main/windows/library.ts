import { BrowserWindow, nativeTheme } from "electron";
import { rendererPreloadPath } from "./load";

const canvasBackground = () => (nativeTheme.shouldUseDarkColors ? "#161826" : "#f1f1f6");
const webPrefs = (preload = rendererPreloadPath()) => ({ preload, contextIsolation: true, sandbox: true });

export function createLibraryWindow(): BrowserWindow {
  const preload = rendererPreloadPath();
  console.log("[earshot] preload", preload);
  return new BrowserWindow({
    width: 1100, height: 740, minWidth: 800, minHeight: 560, title: "Earshot",
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 16 },
    show: false, backgroundColor: canvasBackground(), webPreferences: webPrefs(preload),
  });
}

export function createGlanceWindow(): BrowserWindow {
  return new BrowserWindow({
    width: 380, height: 300, minWidth: 320, minHeight: 220, title: "Earshot",
    alwaysOnTop: true, show: false, frame: false, transparent: false, hasShadow: true, roundedCorners: true,
    backgroundColor: canvasBackground(), minimizable: false, maximizable: false, fullscreenable: false,
    webPreferences: webPrefs(),
  });
}
