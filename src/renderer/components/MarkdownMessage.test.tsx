/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownMessage } from "./MarkdownMessage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MarkdownMessage", () => {
  it("renders a comparison table with column headings and preserves escaped pipes and following prose", () => {
    render(<MarkdownMessage text={"요약\n| 상태 | 건수 |\n| --- | ---: |\n| 성공 \\| 확인 | **127** |\n| 실패 | 3 |\n후속 설명"} />);
    expect(screen.getByRole("columnheader", { name: "건수" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "성공 | 확인" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "127" }).style.textAlign).toBe("right");
    expect(screen.getByText("후속 설명")).toBeTruthy();
  });

  it("renders headings, lists, inline code, and fenced code blocks", () => {
    render(
      <MarkdownMessage
        text={"# 제목\n\n- 첫째\n- 둘째\n\n`inline`\n\n```ts\nconst value = 1;\n```"}
      />,
    );

    expect(screen.getByRole("heading", { name: "제목" }).tagName).toBe("H1");
    expect(screen.getByRole("list")).toBeTruthy();
    expect(screen.getByText("inline").tagName).toBe("CODE");
    const fencedCode = screen.getByText("const value = 1;");
    expect(fencedCode.tagName).toBe("CODE");
    expect(fencedCode.className).toContain("language-ts");
  });

  it("copies fenced code and reports success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<MarkdownMessage text={"```ts\nconst value = 1;\n```"} />);

    fireEvent.click(screen.getByRole("button", { name: "코드 복사" }));

    await screen.findByRole("button", { name: "복사됨" });
    expect(writeText).toHaveBeenCalledWith("const value = 1;");
  });

  it("adds language-specific syntax tokens to TypeScript code", () => {
    const { container } = render(<MarkdownMessage text={'```ts\nconst value = "hello";\n```'} />);

    expect(container.querySelector(".token-keyword")?.textContent).toBe("const");
    expect(container.querySelector(".token-string")?.textContent).toBe('"hello"');
  });

  it("opens markdown links through the desktop external-link boundary", () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { openExternal },
    });

    render(<MarkdownMessage text={"[문서](https://example.com/docs)"} />);

    fireEvent.click(screen.getByRole("link", { name: "문서" }));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("renders ordered lists", () => {
    const { container } = render(<MarkdownMessage text={"1. 첫 번째\n2. 두 번째"} />);
    const list = container.querySelector("ol");
    expect(list).toBeTruthy();
    expect(list?.querySelectorAll("li")).toHaveLength(2);
    expect(list?.textContent).toContain("첫 번째");
  });

  it("never turns raw html into DOM elements", () => {
    const { container } = render(<MarkdownMessage text={'<img src="x" onerror="alert(1)">'} />);

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText('<img src="x" onerror="alert(1)">')).toBeTruthy();
  });
});
