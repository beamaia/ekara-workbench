import { describe, expect, it, vi } from "vitest";
import { DESKTOP_EVENT, installDesktopBridge } from "./desktop";

describe("desktop bridge", () => {
  it("opens settings on the desktop menu's event and ignores anything else", () => {
    const target = new EventTarget();
    const openSettings = vi.fn();
    const off = installDesktopBridge(target, { openSettings });
    target.dispatchEvent(new CustomEvent(DESKTOP_EVENT, { detail: { action: "something-else" } }));
    target.dispatchEvent(new CustomEvent(DESKTOP_EVENT));
    expect(openSettings).not.toHaveBeenCalled();
    target.dispatchEvent(new CustomEvent(DESKTOP_EVENT, { detail: { action: "open-settings" } }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    off();
    target.dispatchEvent(new CustomEvent(DESKTOP_EVENT, { detail: { action: "open-settings" } }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});
