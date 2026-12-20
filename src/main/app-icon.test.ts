import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  nativeImage: {
    createFromDataURL: (url: string) => ({ url }),
  },
}));

import { createTrayIcon, createWindowIcon, TRAY_ICON_DATA_URL, WINDOW_ICON_DATA_URL } from "./app-icon";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePngHeader(dataUrl: string): { width: number; height: number } {
  const prefix = "data:image/png;base64,";
  expect(dataUrl.startsWith(prefix)).toBe(true);
  const buffer = Buffer.from(dataUrl.slice(prefix.length), "base64");
  expect(buffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buffer.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

describe("app-icon", () => {
  it("provides valid 32x32 tray and 128x128 window PNG data URLs", () => {
    expect(decodePngHeader(TRAY_ICON_DATA_URL)).toEqual({ width: 32, height: 32 });
    expect(decodePngHeader(WINDOW_ICON_DATA_URL)).toEqual({ width: 128, height: 128 });
    expect(createTrayIcon()).toEqual({ url: TRAY_ICON_DATA_URL });
    expect(createWindowIcon()).toEqual({ url: WINDOW_ICON_DATA_URL });
  });
});
