import { expect, it } from "vitest";
import { userMessageDisplayText } from "./user-message-text";

it("keeps plain user text untouched", () => {
  expect(userMessageDisplayText("안녕")).toBe("안녕");
});

it("hides the attached-context payload while keeping the visible @file: ref", () => {
  const stored = '@file:attachments/notes.txt\n\n이 파일을 읽어줘\n\n--- Attached Context ---\n\n📄 `attachments/notes.txt` (12 B)\n```\nhello world\n```';
  expect(userMessageDisplayText(stored)).toBe("@file:attachments/notes.txt\n\n이 파일을 읽어줘");
});

it("hoists refs an older backend stripped from the visible prose", () => {
  const stored = '이 파일을 읽어줘\n\n--- Attached Context ---\n\n@file:attachments/notes.txt → `attachments/notes.txt`\n```\nhello\n```';
  expect(userMessageDisplayText(stored)).toBe("@file:attachments/notes.txt\n\n이 파일을 읽어줘");
});

it("strips context warnings without an attached-context block", () => {
  const stored = "확인해줘\n\n--- Context Warnings ---\n- context is large";
  expect(userMessageDisplayText(stored)).toBe("확인해줘");
});
