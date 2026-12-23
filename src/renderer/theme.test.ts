/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, getTheme, storeTheme, subscribeTheme } from "./theme";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("theme", () => {
  it("reads, applies, and stores the active theme", () => {
    expect(getTheme()).toBe("light");
    storeTheme("dark");
    expect(getTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("synchronizes theme changes across windows via storage events", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeTheme(onChange);

    localStorage.setItem("surface-theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "other-key", newValue: "x" }));
    expect(onChange).not.toHaveBeenCalled();

    window.dispatchEvent(new StorageEvent("storage", { key: "surface-theme", newValue: "dark" }));
    expect(onChange).toHaveBeenLastCalledWith("dark");

    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(onChange).toHaveBeenLastCalledWith("light");

    unsubscribe();
    localStorage.setItem("surface-theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "surface-theme", newValue: "dark" }));
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
