import { expect, it, vi } from "vitest";
import { dispatchSkill, gatewaySkills, skillInvocation } from "./gateway-skills";
import type { GatewayRequest } from "./gateway-conversation";

const catalog = { skills: { "/review": {}, "/help": {}, "/shell": {} }, canon: { "/help": "/help", "/shell": "/shell" }, pairs: [["/review", "Review code"], ["/help", "Help"]] };
it("lists only skills and excludes canonical and quick-command collisions", async () => {
  const request = vi.fn(async () => catalog) as GatewayRequest;
  expect(await gatewaySkills(request)).toEqual([{ name: "review", description: "Review code" }]);
  expect(skillInvocation("/review first\nsecond")).toEqual({ name: "review", arg: "first\nsecond" });
  expect(skillInvocation("a /review")).toBeUndefined();
});
it("rejects incomplete catalogs and non-skill dispatch payloads", async () => {
  await expect(gatewaySkills(vi.fn(async () => ({ skills: {}, pairs: [], warning: "skill discovery unavailable" })) as GatewayRequest)).rejects.toThrow("목록");
  await expect(dispatchSkill(vi.fn(async () => ({ type: "exec", output: "ran" })) as GatewayRequest, "live", { name: "review", arg: "" })).rejects.toThrow("반환하지");
});
it("returns the list when the catalog carries only an advisory warning", async () => {
  const request = vi.fn(async () => ({ ...catalog, warning: "slash command /kanban unavailable — name taken by built-in" })) as GatewayRequest;
  expect(await gatewaySkills(request)).toEqual([{ name: "review", description: "Review code" }]);
});
it("checks the server profile before reading an explicitly selected remote profile catalog", async () => {
  const request = vi.fn(async (method: string) => method === "config.get" ? { home: "/root/.hermes" }
    : method === "profiles.list" ? { profiles: [{ name: "research", path: "/root/.hermes/profiles/research" }, { name: "default", path: "/root/.hermes" }] } : catalog);
  await expect(gatewaySkills(request as GatewayRequest, "research")).rejects.toThrow("프로필");
  expect(request).not.toHaveBeenCalledWith("commands.catalog");
  expect(await gatewaySkills(request as GatewayRequest, "default")).toHaveLength(1);
});

