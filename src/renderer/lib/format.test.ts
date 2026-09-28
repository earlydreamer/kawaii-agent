import { describe, expect, it } from "vitest";
import { characterStateLabel, serverProfileSuffix, toChatMessages } from "./format";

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

  it("distinguishes run failure from connection error", () => {
    expect(characterStateLabel("error")).toBe("실행이 실패했어");
    expect(characterStateLabel("connection-error")).toBe("연결 확인 필요");
    expect(characterStateLabel("tool-error")).toBe("도구가 실패했어");
    expect(characterStateLabel("greeting")).toBe("연결됐어");
    expect(characterStateLabel("sleepy")).toBe("조용하네");
    expect(characterStateLabel("ok")).toBe("알겠어");
  });
});

describe("serverProfileSuffix", () => {
  it("annotates only a differing server-reported profile", () => {
    expect(serverProfileSuffix("alice", "default")).toBe(" → default");
    expect(serverProfileSuffix("alice", "alice")).toBe("");
    expect(serverProfileSuffix("alice", " alice ")).toBe("");
    expect(serverProfileSuffix("alice", undefined)).toBe("");
    expect(serverProfileSuffix("alice", "")).toBe("");
    expect(serverProfileSuffix("alice", "  ")).toBe("");
    expect(serverProfileSuffix(undefined, "default")).toBe(" → default");
    expect(serverProfileSuffix(undefined, undefined)).toBe("");
  });
});
