import { expect, it } from "vitest";
import { parseSessionCommand } from "./session-commands";
import { fastReportMatches } from "./model-options";

it.each(["/reasoning show", "/reasoning hide", "/reasoning full", "/reasoning off", "/reasoning high --global", "/fast -g normal", "/undo 2 --global"])("refuses shared/global mutation while preserving %s", value => {
  expect(() => parseSessionCommand(value)).toThrow();
});
it.each([
  ["/Reasoning high --session", "reasoning", "high"], ["/reasoning persistent", "reasoning", "persistent"],
  ["/fast", "fast", ""], ["/fast ultra", "fast", "ultra"],
  ["/fast cold", "fast", "cold"], ["/undo 2", "undo", "2"], ["/retry", "retry", ""], ["/compact focus topic", "compact", "focus topic"],
  ["/compact compare the -g behavior", "compact", "compare the -g behavior"], ["/compress --global topic", "compress", "--global topic"],
])("keeps the adopted official command %s", (text, name, arg) => expect(parseSessionCommand(text)).toEqual({ name, arg }));
it.each(["/", "/rea", "/research question", "/model other"])("leaves %s to the catalog/refusal path", text => expect(parseSessionCommand(text)).toBeUndefined());
it("does not mistake bounded auto/cold settings for a static fast report", () => {
  expect(fastReportMatches("cold", { tier: "cold", fast: false })).toBe(true);
  expect(fastReportMatches("auto", { tier: "auto", fast: false })).toBe(true);
  expect(fastReportMatches("auto", { tier: "auto", fast: true })).toBe(false);
  expect(fastReportMatches("fast", { tier: "priority", fast: true })).toBe(true);
});
