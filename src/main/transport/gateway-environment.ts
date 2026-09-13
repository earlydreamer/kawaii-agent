import { win32, posix } from "node:path";

/** Keep user tools available while anchoring Python to the selected venv. */
export function gatewayEnvironment(python: string, inherited: NodeJS.ProcessEnv, platform = process.platform): NodeJS.ProcessEnv {
  const env = { ...inherited };
  const { dirname, delimiter } = platform === "win32" ? win32 : posix;
  const pythonBin = dirname(python);
  const pathKeys = Object.keys(env).filter((key) => platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH");
  const pathKey = pathKeys[0] ?? "PATH";
  const previousPath = env[pathKey];
  const cleared = new Set([
    "PYTHONHOME", "PYTHONSTARTUP", "PYTHONUSERBASE", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__",
    "HERMES_DESKTOP", "HERMES_DESKTOP_READY_FILE", "HERMES_PARENT_START_MARKER", "HERMES_PARENT_NONCE",
  ]);
  for (const key of Object.keys(env)) {
    if (cleared.has(platform === "win32" ? key.toUpperCase() : key)) delete env[key];
  }
  for (const key of pathKeys) delete env[key];
  env[pathKey] = [pythonBin, previousPath].filter(Boolean).join(delimiter);
  env.VIRTUAL_ENV = dirname(pythonBin);
  return env;
}
