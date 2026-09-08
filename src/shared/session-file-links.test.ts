import { expect, it } from "vitest";
import { sessionFileLinks } from "./session-file-links";

it("recognizes explicit absolute Markdown files, decodes paths once and deduplicates", () => {
  expect(sessionFileLinks('[보고서](</tmp/한글 report.md>) [다시](/tmp/한글%20report.md) [Windows](C:\\output\\a.txt) [URL](file:///C:/output/a%20b.txt)'))
    .toEqual([{ path: "/tmp/한글 report.md", name: "보고서" }, { path: "C:\\output\\a.txt", name: "Windows" }, { path: "C:/output/a b.txt", name: "URL" }]);
});

it("excludes remote, relative, image, code and incomplete fenced references", () => {
  expect(sessionFileLinks('[remote](https://example.com/a.txt) [relative](a.txt) ![image](/tmp/a.png) [UNC](//server/a.txt) [filehost](file://server/a.txt)\n`[inline](/tmp/inline)`\n```md\n[code](/tmp/code)\n```\n~~~\n[unfinished](/tmp/unfinished)')).toEqual([]);
  expect(sessionFileLinks('[bad](/tmp/%00secret) [broken](/tmp/%zz)')).toEqual([]);
});
