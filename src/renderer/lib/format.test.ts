import { describe, expect, it } from "vitest";
import { approvalCopy, characterStateLabel, serverProfileSuffix, toChatMessages, toErrorMessage } from "./format";

describe("toErrorMessage", () => {
  it.each(["session:timeline", "session:request-detail", "session:messages"])("unwraps the Electron invoke error for %s", (channel) => {
    const message = "서버에서 작업 이력을 불러오지 못했어. 다시 시도해줘.\n추가 안내";
    expect(toErrorMessage(new Error(`Error invoking remote method '${channel}': Error: ${message}`))).toBe(message);
  });

  it("also unwraps string rejections and messages without a serialized Error name", () => {
    expect(toErrorMessage("Error invoking remote method 'session:messages': 읽기 실패")).toBe("읽기 실패");
  });

  it.each([new Error("일반 오류: Error: 원문"), "일반 문자열", 42, null, undefined])("preserves ordinary failures: %s", (reason) => {
    expect(toErrorMessage(reason)).toBe(reason instanceof Error ? reason.message : String(reason));
  });

  it("preserves an invoke-like phrase inside the actual message", () => {
    const message = "원문: Error invoking remote method 'example': Error: 상세";
    expect(toErrorMessage(new Error(message))).toBe(message);
  });
});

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
    expect(characterStateLabel("celebrating")).toBe("완료했어요");
  });

  it("distinguishes run failure from connection error", () => {
    expect(characterStateLabel("error")).toBe("실행하지 못했어요");
    expect(characterStateLabel("connection-error")).toBe("연결 확인 필요");
    expect(characterStateLabel("tool-error")).toBe("도구 실행에 실패했어요");
    expect(characterStateLabel("greeting")).toBe("연결됐어요");
    expect(characterStateLabel("sleepy")).toBe("쉬고 있어요");
    expect(characterStateLabel("ok")).toBe("알겠어요");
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

describe("approvalCopy", () => {
  it("returns dedicated copy for spend approvals", () => {
    expect(approvalCopy(undefined, "spend")).toEqual({
      title: "유료 작업을 시작할까요?",
      docked: "이 유료 작업을 시작할까요?",
      group: "유료 작업 시작 요청",
      subject: "유료 작업 요청",
      pending: "유료 작업 시작 확인이 필요해요",
    });
  });
});
