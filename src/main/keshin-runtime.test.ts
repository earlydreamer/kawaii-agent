import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => resolve(process.cwd()),
  },
}));

import { resolveKeshinStaticAsset } from "./keshin-runtime";

describe("resolveKeshinStaticAsset", () => {
  it("isolates vendor js whitelists between unlimited and upstream runtimes", async () => {
    expect((await resolveKeshinStaticAsset("host.html", "unlimited"))?.contentType).toContain("text/html");
    expect((await resolveKeshinStaticAsset("host.html", "upstream"))?.contentType).toContain("text/html");

    expect(await resolveKeshinStaticAsset("js/hands.js", "upstream")).toBeDefined();
    expect(await resolveKeshinStaticAsset("js/twin.js", "upstream")).toBeDefined();
    expect(await resolveKeshinStaticAsset("js/hands.js", "unlimited")).toBeUndefined();
    expect(await resolveKeshinStaticAsset("js/twin.js", "unlimited")).toBeUndefined();

    expect(await resolveKeshinStaticAsset("js/pair/brain.js", "unlimited")).toBeDefined();
    expect(await resolveKeshinStaticAsset("js/pair/brain.js", "upstream")).toBeUndefined();

    expect(await resolveKeshinStaticAsset("../package.json", "upstream")).toBeUndefined();
    expect(await resolveKeshinStaticAsset("js/../LICENSE", "upstream")).toBeUndefined();
    expect(await resolveKeshinStaticAsset("LICENSE", "upstream")).toBeUndefined();
  });
});
