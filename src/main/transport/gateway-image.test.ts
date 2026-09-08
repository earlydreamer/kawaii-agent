import { expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES, type ImageAttachment } from "../../shared/protocol";
const decoded = vi.hoisted(() => ({ isEmpty: vi.fn(() => false), getSize: () => ({ width: 1200, height: 600 }),
  resize: vi.fn(() => ({ toJPEG: () => Buffer.from("thumbnail") })) }));
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: () => decoded } }));
import { prepareGatewayImage } from "./gateway-image";
const image: ImageAttachment = { mimeType: "image/png", dataUrl: "data:image/png;base64,YWJj", size: 3, name: "private.png" };
it("validates IPC bytes and produces a bounded thumbnail without sending the client filename as a path", () => {
  expect(prepareGatewayImage(image)).toEqual({ contentBase64: "YWJj", filename: "attachment.png", name: "private.png", previewUrl: "data:image/jpeg;base64,dGh1bWJuYWls" });
  expect(decoded.resize).toHaveBeenCalledWith({ width: 320 });
  for (const invalid of [{ size: 2 }, { size: MAX_IMAGE_BYTES + 1 }, { dataUrl: "file:///private.png" },
    { dataUrl: "data:image/png;base64,%%%%" }, { mimeType: "image/svg+xml" }]) {
    expect(() => prepareGatewayImage({ ...image, ...invalid } as ImageAttachment)).toThrow("10MB");
  }
  decoded.isEmpty.mockReturnValueOnce(true);
  expect(() => prepareGatewayImage(image)).toThrow("유효한");
});
