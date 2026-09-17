import { expect, it } from "vitest";
import { MAX_FILE_BYTES, type FileAttachment } from "../../shared/protocol";
import { prepareGatewayFile } from "./gateway-file";

const file: FileAttachment = {
  name: "notes.txt",
  mimeType: "text/plain",
  dataUrl: "data:text/plain;base64,aGVsbG8=",
  size: 5,
};

it("accepts a data_url upload and keeps a gateway-visible path as a naming hint", () => {
  expect(prepareGatewayFile({ ...file, path: "C:/docs/notes.txt" }))
    .toEqual({ name: "notes.txt", dataUrl: file.dataUrl, path: "C:/docs/notes.txt" });
});

it("accepts a local path without bytes so local connections skip the upload", () => {
  expect(prepareGatewayFile({ name: "notes.txt", mimeType: "text/plain", size: 5, path: "C:/docs/notes.txt" }))
    .toEqual({ name: "notes.txt", dataUrl: undefined, path: "C:/docs/notes.txt" });
});

it("rejects attachments with neither a readable path nor bytes", () => {
  for (const invalid of [
    { dataUrl: undefined, path: undefined },
    { dataUrl: "", path: "" },
    { dataUrl: undefined, path: "bad\x07path" },
  ]) {
    expect(() => prepareGatewayFile({ ...file, ...invalid } as FileAttachment)).toThrow("64MB");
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
    expect(() => prepareGatewayFile({ ...file, ...invalid } as FileAttachment)).toThrow("64MB");
  }
});
