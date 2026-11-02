/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityItem } from "../types";
import { RunSummary } from "./RunSummary";

afterEach(cleanup);

function started(toolCall: string, tool: string, detail: string, startedAt: number): ActivityItem {
  return { id: `run-1:${toolCall}:start`, kind: "started", tool, detail, startedAt, runId: "run-1" };
}

function completed(toolCall: string, tool: string, duration: number, completedAt: number, error = false): ActivityItem {
  return { id: `run-1:${toolCall}:complete`, kind: "completed", tool, duration, error, completedAt, runId: "run-1" };
}

describe("RunSummary", () => {
  it("labels clarify calls and shows how an unanswered clarify ended (v0.22.5 outcome)", () => {
    // 공식 clarify 도구 결과: {responses, outcome}. outcome은 submitted·timed_out·cancelled·undelivered.
    const clarify = (call: string, outcome: string, asString = true): ActivityItem => {
      const result = { responses: [{ question: "Q", status: "unanswered", user_response: null }], outcome };
      return { ...completed(call, "clarify", 0.2, 5000), result: asString ? JSON.stringify(result) : result };
    };
    render(<RunSummary live={false} items={[
      started("a", "clarify", "a", 1000), clarify("a", "submitted"),
      started("b", "clarify", "b", 1100), clarify("b", "timed_out"),
      started("c", "clarify", "c", 1200), clarify("c", "cancelled", false),
      started("d", "clarify", "d", 1300), clarify("d", "undelivered"),
    ]} />);

    expect(screen.getByText(/작업 4개/).closest("summary")!.textContent).toContain("질문 4");
    const times = [..."abcd"].map(id => screen.getByText(id).nextElementSibling?.textContent);
    expect(times).toEqual(["0.2초", "시간 초과 · 0.2초", "건너뜀 · 0.2초", "전달 안 됨 · 0.2초"]);
  });

  it("pairs started/completed items into calls and counts tools with labels", () => {
    render(<RunSummary live={false} items={[
      started("a", "terminal", "kubectl get pods", 1000),
      completed("a", "terminal", 1.8, 2800),
      started("b", "read_file", "read_file /home/me/report.md", 2900),
      completed("b", "read_file", 0.1, 3000),
      started("c", "terminal", "kubectl logs deploy/ai", 3100),
      completed("c", "terminal", 0.5, 3600, true),
    ]} />);

    const summary = screen.getByText(/작업 3개/).closest("summary")!;
    expect(summary.textContent).toContain("작업 3개");
    expect(summary.textContent).toContain("터미널 2, 파일 읽기 1");
    expect(summary.textContent).toContain("2.6초");

    expect(screen.getByText("kubectl get pods")).toBeTruthy();
    expect(screen.getByText("실패 · 0.5초")).toBeTruthy();
    expect(screen.getByText("1.8초")).toBeTruthy();
  });

  it("shows progress while the run is live", () => {
    render(<RunSummary live items={[
      started("a", "terminal", "kubectl get pods", Date.now() - 3000),
      completed("a", "terminal", 1.8, Date.now() - 1000),
      started("b", "web_search", "검색 질의", Date.now() - 900),
    ]} />);

    expect(screen.getByText(/작업 2개 진행 중/)).toBeTruthy();
    expect(document.querySelector(".run-spinner")).toBeTruthy();
    expect(screen.getByText("실행 중")).toBeTruthy();
  });

  it("keeps a completed row visible when its started pair is missing", () => {
    render(<RunSummary live={false} items={[
      completed("solo", "terminal", 0.4, 9000),
    ]} />);

    expect(screen.getByText(/작업 1개/)).toBeTruthy();
    expect(screen.getByText(/작업 1개/).closest("summary")!.textContent).toContain("0.4초");
  });

  it("sums reported durations when replayed events share one timestamp", () => {
    const at = 5000;
    render(<RunSummary live={false} items={[
      started("a", "terminal", "npm test", at),
      completed("a", "terminal", 2.1, at),
      started("b", "terminal", "npm run package", at),
      completed("b", "terminal", 2.1, at),
    ]} />);

    expect(screen.getByText(/작업 2개/).closest("summary")!.textContent).toContain("4.2초");
  });

  it("falls back to the raw tool name for unmapped tools", () => {
    render(<RunSummary live={false} items={[
      started("a", "memory_search", "기억 조회", 100),
      completed("a", "memory_search", 0.2, 300),
    ]} />);

    expect(screen.getByText(/memory_search 1/)).toBeTruthy();
  });
});
