import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createRuntimeStateStore } from "../src/lib/state.js";
import { repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

describe("mission providers command", () => {
  it("shows current workspace defaults and available providers", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-providers-show-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    const command = await execFileAsync("bun", [repoPath("src", "main.ts"), "providers"], {
      cwd: workspaceRoot,
    });

    expect(command.stdout.includes("Mission provider defaults")).toBe(true);
    expect(command.stdout.includes("- worker: kimi")).toBe(true);
    expect(command.stdout.includes("- validator: codex")).toBe(true);
    expect(command.stdout.includes("Available worker providers: kimi")).toBe(true);
    expect(command.stdout.includes("Available validator providers: codex")).toBe(true);
  });

  it("persists workspace defaults when valid providers are selected", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-providers-set-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const store = await createRuntimeStateStore({ workspaceRoot });

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "providers", "kimi", "codex"],
      {
        cwd: workspaceRoot,
      }
    );

    expect(command.stdout.includes("Mission provider defaults updated.")).toBe(true);
    expect(await store.readProviderSelection()).toEqual({
      worker: "kimi",
      validator: "codex",
    });
  });
});
