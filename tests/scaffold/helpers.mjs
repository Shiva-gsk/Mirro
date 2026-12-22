import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function runPnpm(args, options = {}) {
  if (process.env.npm_execpath) {
    return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: root,
      encoding: "utf8",
      ...options,
    });
  }

  if (process.platform === "win32") {
    return execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `pnpm ${args.join(" ")}`], {
      cwd: root,
      encoding: "utf8",
      ...options,
    });
  }

  return execFileSync("pnpm", args, {
    cwd: root,
    encoding: "utf8",
    ...options,
  });
}
