// dev 기동에서 부모 터미널의 stdout/stderr 파이프가 먼저 죽으면 console.*가
// EPIPE를 던진다. Electron 내부 replyWithError → console.error 경로로
// uncaught exception 대화상자가 모달로 떠 UI를 마비시키는 사고를 막는다(legacy#250).
// 스트림 'error' 이벤트와 동기 throw 두 경로를 모두 흡수한다.

type ConsoleLike = Pick<Console, "log" | "info" | "warn" | "error" | "debug">;

export function installStdioGuard(
  streams: Array<Pick<NodeJS.WriteStream, "on"> | undefined> = [process.stdout, process.stderr],
  target: ConsoleLike = console,
): void {
  for (const stream of streams) {
    stream?.on("error", () => undefined);
  }
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      try {
        original(...args);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== "EPIPE") throw error;
      }
    };
  }
}
