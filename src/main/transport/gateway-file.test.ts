import { expect, it } from "vitest";
import { MAX_FILE_BYTES, type FileAttachment } from "../../shared/protocol";
import { prepareGatewayFile } from "./gateway-file";

const file: FileAttachment = {
  name: "notes.txt",
  mimeType: "text/plain",
  dataUrl: "data:text/plain;base64,aGVsbG8=",
  size: 5,
};

it.each(["remote", undefined] as const)("uses only selected bytes without a confirmed local connection (%s)", (mode) => {
  expect(prepareGatewayFile({ ...file, path: "C:/docs/notes.txt" }, mode))
    .toEqual({ name: "notes.txt", dataUrl: file.dataUrl });
  expect(() => prepareGatewayFile({ ...file, dataUrl: undefined, path: "C:/docs/notes.txt" }, mode))
    .toThrow("다시 선택");
});

it("accepts a local path without bytes so local connections skip the upload", () => {
  expect(prepareGatewayFile({ name: "notes.txt", mimeType: "text/plain", size: 5, path: "C:/docs/notes.txt" }, "local-attach"))
    .toEqual({ name: "notes.txt", path: "C:/docs/notes.txt" });
  expect(prepareGatewayFile({ ...file, path: "C:/docs/notes.txt" }, "local-attach"))
    .toEqual({ name: "notes.txt", path: "C:/docs/notes.txt" });
  expect(prepareGatewayFile(file, "local-attach")).toEqual({ name: file.name, dataUrl: file.dataUrl });
});

it("rejects attachments with neither a readable path nor bytes", () => {
  for (const invalid of [
    { dataUrl: undefined, path: undefined },
    { dataUrl: "", path: "" },
    { dataUrl: undefined, path: "bad\x07path" },
  ]) {
    expect(() => prepareGatewayFile({ ...file, ...invalid } as FileAttachment, "local-attach")).toThrow("다시 선택");
  }
});

it("rejects empty, oversized, or malformed uploads", () => {
  for (const invalid of [
    { size: 0 },
    { size: MAX_FILE_BYTES + 1 },
    { size: 4 },
    { name: " " },
    { name: "x".repeat(513) },
    { dataUrl: "file:///etc/passwd" },
    { dataUrl: "data:text/plain;base64,%%%%" },
  ]) {
    expect(() => prepareGatewayFile({ ...file, ...invalid } as FileAttachment, "remote")).toThrow("64MB");
  }
});
