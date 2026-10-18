/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionCompressionDialog } from "./SessionCompressionDialog";
import { MoreMenu } from "./MoreMenu";
import { GatewayProgress } from "./GatewayProgress";
import { compressionIsBusy, emptySessionProgress } from "../../shared/session-progress";

afterEach(cleanup);
it("opens from the existing menu and submits an optional topic once through the dedicated action", () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const open = vi.fn(), submit = vi.fn(), close = vi.fn();
  const menu = render(<MoreMenu activities={0} activityWindowVisible={false} onOpenSettings={() => undefined} onCompress={open} />);
  fireEvent.click(screen.getByRole("button", { name: "더보기" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /대화 압축/ }));
  expect(open).toHaveBeenCalledOnce(); expect(screen.queryByRole("menu")).toBeNull(); menu.unmount();
  render(<SessionCompressionDialog blocked={false} onSubmit={submit} onClose={close} />);
  fireEvent.change(screen.getByRole("textbox", { name: "압축 주제 (선택)" }), { target: { value: "keep authentication context" } });
  const button = screen.getByRole("button", { name: "공식 서버에서 압축" }); fireEvent.click(button); fireEvent.click(button);
  expect(submit).toHaveBeenCalledOnce(); expect(submit).toHaveBeenCalledWith("keep authentication context"); expect(close).toHaveBeenCalledOnce();
});

it("keeps a blocked dialog read-only and cancel never requests compression", () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const submit = vi.fn(), close = vi.fn();
  render(<SessionCompressionDialog blocked onSubmit={submit} onClose={close} />);
  fireEvent.click(screen.getByRole("button", { name: "공식 서버에서 압축" }));
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(submit).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
});

it.each(["pending", "unknown", "settled", "aborted", "locked", "completed"] as const)("shows the source result distinctly even after the window reopens (%s)", phase => {
  const progress = { ...emptySessionProgress(), compression: { phase, text: `reported ${phase}` } };
  expect(compressionIsBusy(progress)).toBe(["pending", "unknown"].includes(phase));
  const view = render(<GatewayProgress progress={progress} />);
  expect(screen.getByText(`reported ${phase}`).getAttribute("data-compression-phase")).toBe(phase);
  view.unmount(); render(<GatewayProgress progress={progress} />);
  expect(screen.getByText(`reported ${phase}`)).toBeTruthy();
});
