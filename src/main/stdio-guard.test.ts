import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { installStdioGuard } from "./stdio-guard";

type FakeConsole = Pick<Console, "log" | "info" | "warn" | "error" | "debug">;

function fakeConsole(impl: (...args: unknown[]) => void): FakeConsole {
  return { log: impl, info: impl, warn: impl, error: impl, debug: impl };
}

function epipe(): NodeJS.ErrnoException {
  return Object.assign(new Error("broken pipe"), { code: "EPIPE" });
}

describe("installStdioGuard", () => {
  it("stdio 스트림의 error 이벤트를 흡수한다", () => {
    const stream = new EventEmitter() as unknown as NodeJS.WriteStream;
    installStdioGuard([stream], fakeConsole(() => undefined));
    expect(() => stream.emit("error", epipe())).not.toThrow();
    expect(() => stream.emit("error", new Error("other"))).not.toThrow();
  });

  it("console 메서드의 동기 EPIPE throw를 흡수한다", () => {
    const target = fakeConsole(() => {
      throw epipe();
    });
    installStdioGuard([], target);
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      expect(() => target[method]("x")).not.toThrow();
    }
  });

  it("EPIPE가 아닌 동기 오류는 다시 던진다", () => {
    const target = fakeConsole(() => {
      throw new Error("unexpected");
    });
    installStdioGuard([], target);
    expect(() => target.error("x")).toThrow("unexpected");
  });

  it("정상 호출은 인자를 그대로 전달한다", () => {
    const calls: unknown[][] = [];
    const target = fakeConsole((...args) => calls.push(args));
    installStdioGuard([], target);
    target.warn("hello", 42);
    expect(calls).toEqual([["hello", 42]]);
  });
});
