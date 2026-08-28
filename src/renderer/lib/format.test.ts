import { describe, expect, it } from "vitest";
import { characterStateLabel, toChatMessages } from "./format";

describe("toChatMessages", () => {
  it("prefers Hermes message ids over positional history keys", () => {
    expect(toChatMessages([
      { id: "msg-a", role: "user", content: "hi" },
      { id: "msg-b", role: "assistant", content: "hello" },
    ])).toEqual([
      { id: "msg-a", role: "user", text: "hi" },
      { id: "msg-b", role: "assistant", text: "hello" },
    ]);
  });

  it("namespaces generated ids so prepended pages do not collide", () => {
    expect(toChatMessages([{ role: "user", content: "old" }], "hist-20")).toEqual([
      { id: "hist-20-0", role: "user", text: "old" },
    ]);
  });
});

describe("characterStateLabel", () => {
  it("labels the transient completion reaction", () => {
    expect(characterStateLabel("celebrating")).toBe("완료했어");
  });
});
