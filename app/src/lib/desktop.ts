/**
 * Hooks for the desktop app (desktop/, Tauri). Its native menu cannot call into the page, so it
 * dispatches `ekara:desktop` events on window; in a browser nothing sends them and this is inert.
 */
export type DesktopAction = "open-settings";

export interface DesktopHandlers {
  openSettings(): void;
}

export const DESKTOP_EVENT = "ekara:desktop";

export function installDesktopBridge(target: EventTarget, handlers: DesktopHandlers): () => void {
  const onEvent = (e: Event) => {
    const action = (e as CustomEvent<{ action?: DesktopAction }>).detail?.action;
    if (action === "open-settings") handlers.openSettings();
  };
  target.addEventListener(DESKTOP_EVENT, onEvent);
  return () => target.removeEventListener(DESKTOP_EVENT, onEvent);
}
