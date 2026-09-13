import { expect, it } from "vitest";
import { gatewayEnvironment } from "./gateway-environment";

it("anchors Windows child Python and PATH to the selected environment without changing the parent", () => {
  const inherited = { Path: "C:\\other-venv\\Scripts;C:\\tools", PATH: "C:\\duplicate", PythonHome: "C:\\other-python",
    PYTHONUSERBASE: "C:\\user-site", PYTHONSTARTUP: "C:\\startup.py", VIRTUAL_ENV: "C:\\other-venv",
    hermes_desktop: "1", Hermes_Desktop_Ready_File: "stale-ready", hermes_parent_start_marker: "stale-marker", Hermes_Parent_Nonce: "stale-nonce",
    KEEP_TOOL_SETTING: "unchanged" };
  const before = { ...inherited };
  const env = gatewayEnvironment("C:\\Hermes 한글\\venv\\Scripts\\python.exe", inherited, "win32");
  expect(env.Path).toBe("C:\\Hermes 한글\\venv\\Scripts;C:\\other-venv\\Scripts;C:\\tools");
  expect(env.VIRTUAL_ENV).toBe("C:\\Hermes 한글\\venv");
  expect(env.PATH).toBeUndefined();
  expect(env.PythonHome).toBeUndefined();
  expect(env.PYTHONSTARTUP).toBeUndefined();
  expect(env.PYTHONUSERBASE).toBeUndefined();
  expect(env.hermes_desktop).toBeUndefined();
  expect(env.Hermes_Desktop_Ready_File).toBeUndefined();
  expect(env.hermes_parent_start_marker).toBeUndefined();
  expect(env.Hermes_Parent_Nonce).toBeUndefined();
  expect(env.KEEP_TOOL_SETTING).toBe("unchanged");
  expect(inherited).toEqual(before);
});

it("uses POSIX path separators and preserves case-sensitive unrelated environment keys", () => {
  const env = gatewayEnvironment("/home/user/Hermes space/.venv/bin/python", { PATH: "/usr/bin", PYTHONHOME: "/wrong", PythonHome: "unrelated", __PYVENV_LAUNCHER__: "/wrong/python" }, "linux");
  expect(env.PATH).toBe("/home/user/Hermes space/.venv/bin:/usr/bin");
  expect(env.VIRTUAL_ENV).toBe("/home/user/Hermes space/.venv");
  expect(env.PYTHONHOME).toBeUndefined();
  expect(env.__PYVENV_LAUNCHER__).toBeUndefined();
  expect(env.PythonHome).toBe("unrelated");
});
