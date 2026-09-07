/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AccountUsagePanel } from "./AccountUsagePanel";
afterEach(cleanup);
it("labels Nous balances and shows unavailable data without a fabricated zero", () => {
  const { rerender } = render(<AccountUsagePanel connection={{ state: "connected", accountUsage: {
    state: "available", plan: "test", subscriptionRemaining: "$2.00",
  } }} />);
  expect(screen.getByText("서버의 Nous 계정 · test")).toBeTruthy();
  expect(screen.getByText("구독 잔여 $2.00 · 추가 충전 미확인")).toBeTruthy();
  rerender(<AccountUsagePanel connection={{ state: "connected", accountUsage: { state: "unavailable" } }} />);
  expect(screen.queryByText(/\$2.00/)).toBeNull();
  expect(screen.getByText("이 연결에서 확인할 수 있는 계정 잔여량이 없어요.")).toBeTruthy();
});
