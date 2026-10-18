import { expect, it } from "vitest";
import { durableRowId, lastReplyTarget, rebindSurvivors } from "./session-rewrite";
import { applyDisplayEvent, toChatMessages } from "./display-messages";
import type { HermesMessage } from "./protocol";

const rows: HermesMessage[] = [
  { role: "user", row_id: 10, text: "first" }, { role: "assistant", row_id: 11, text: "first answer" },
  { role: "user", row_id: 20, text: '@file:/server/a.txt\nread\n\n@image:"/server/a b.png"\n--- Attached Context ---\n@file:/server/a.txt\nexpanded file contents' },
  { role: "assistant", row_id: 21, text: "last answer" },
];

it("uses only the last official row ID and preserves replay references instead of an excerpt", () => {
  const target = lastReplyTarget(rows, 20);
  expect(target).toMatchObject({ rowId: 20, userIndex: 2, survivors: [10, 11] });
  expect(target.imagePaths).toEqual(["/server/a b.png"]);
  expect(target.text).not.toContain("@image:");
  expect(target.text).toContain("@file:/server/a.txt");
  expect(target.text).not.toContain("expanded file contents");
  expect(() => lastReplyTarget(rows, 10)).toThrow("마지막 질문");
  expect(() => lastReplyTarget(rows.map(row => ({ ...row, row_id: undefined })))).toThrow("서버 기록 ID");
});

it("refuses missing answers, opaque media and non-replayable user projections without guessing a cut", () => {
  expect(() => lastReplyTarget(rows.slice(0, 3))).toThrow("마지막 답변");
  expect(() => lastReplyTarget([{ role: "user", row_id: 1, text: "[이미지 데이터 생략]" }, rows[3]])).toThrow("첨부");
  expect(() => lastReplyTarget([{ role: "user", row_id: 1, text: "correction", display_kind: "steer" }, rows[3]])).toThrow("종류의 입력");
});

it("stages recognized legacy image hints and refuses ambiguous embedded or remote-only hints", () => {
  const target = (text: string) => lastReplyTarget([{ role: "user", row_id: 1, text }, rows[3]]);
  expect(target("look\n\n[Image attached at: /server/old image.png]")).toMatchObject({ text: "look", imagePaths: ["/server/old image.png"] });
  expect(() => target("look [Image attached at: /server/old.png]")).toThrow("이미지의 원래 참조");
  expect(() => target("look\n[Image attached: https://example.invalid/image.png]")).toThrow("이미지의 원래 참조");
});

it("preserves server row remaps and withdraws unproven IDs when no map exists", () => {
  expect(rebindSurvivors(rows.slice(0, 2), { "10": 40, "11": null })).toMatchObject([{ row_id: 40 }, { row_id: undefined }]);
  expect(rebindSurvivors(rows.slice(0, 2), { "10": 40 })[1].row_id).toBe(11);
  expect(rebindSurvivors(rows.slice(0, 2), undefined).every(row => row.row_id === undefined)).toBe(true);
  expect(toChatMessages(rows.map(row => ({ ...row, content: row.text })))[2]).toMatchObject({ rowId: 20, id: "row-20" });
});

it("preserves raw Hermes _row_id targets and clears or rebinds every durable representation", () => {
  const raw: HermesMessage[] = rows.map(row => ({ ...row, _row_id: row.row_id, row_id: undefined }));
  expect(lastReplyTarget(raw, 20)).toMatchObject({ rowId: 20, survivors: [10, 11] });
  expect(toChatMessages(raw.map(row => ({ ...row, content: row.text })))[2]).toMatchObject({ rowId: 20, id: "row-20" });
  const remapped = rebindSurvivors(raw, { "10": 40, "11": null, "20": "invalid" });
  expect(remapped[0]).toMatchObject({ row_id: 40, _row_id: 40 });
  expect(durableRowId(remapped[1])).toBeUndefined();
  expect(remapped[1]._row_id).toBeUndefined();
  expect(durableRowId(remapped[2])).toBeUndefined();
  expect(durableRowId(remapped[3])).toBe(21);
  expect(rebindSurvivors(raw, undefined).every(row => durableRowId(row) === undefined && row._row_id === undefined)).toBe(true);
  expect(rebindSurvivors([{ role: "user", row_id: 10, _row_id: 10, id: 10 }], { "10": 40 })[0])
    .toMatchObject({ row_id: 40, _row_id: 40, id: 40 });
});

it("replaces accepted rewind history while preserving output that arrived before the acceptance reply", () => {
  let display = toChatMessages(rows.map(row => ({ ...row, content: row.text })));
  display = applyDisplayEvent(display, { type: "conversation.delta", runId: "new", text: "intermediate" });
  display = applyDisplayEvent(display, { type: "conversation.interim", runId: "new", text: "intermediate" });
  display = applyDisplayEvent(display, { type: "conversation.reasoning", runId: "new", text: "new reasoning", replace: false });
  display = applyDisplayEvent(display, { type: "conversation.delta", runId: "new", text: "new answer" });
  display = applyDisplayEvent(display, { type: "conversation.rewound", runId: "new", messages: rows.slice(0, 3).map(row => ({ ...row, content: row.text })) });
  expect(display.some(row => row.text === "last answer")).toBe(false);
  expect(display.filter(row => row.text === "new answer")).toHaveLength(1);
  expect(display.some(row => row.text === "intermediate")).toBe(true);
  expect(display.at(-1)?.reasoning).toBe("new reasoning");
  expect(display.find(message => message.rowId === 20)).toMatchObject({ runId: "new", delivery: "accepted" });
});
