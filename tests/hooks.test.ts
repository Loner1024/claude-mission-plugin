import { describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoPath } from "./test-helpers.js";

type HookEntry = {
  matcher?: string;
  hooks?: Array<{
    type?: string;
    command?: string;
  }>;
  description?: string;
};

type HookSettings = {
  hooks?: {
    PreToolUse?: HookEntry[];
  };
};

async function runHookCommand(input: string, command: string, cwd: string): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  return await new Promise((resolve, reject) => {
    const child = spawn("bash", ["-lc", command], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(Buffer.from(chunk));
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    child.stdin.end(input);
  });
}

async function readHooks(): Promise<HookSettings> {
  const content = await readFile(repoPath("plugins", "mission", "hooks", "hooks.json"), "utf8");
  return JSON.parse(content) as HookSettings;
}

function findPreToolHook(settings: HookSettings, matcher: string): HookEntry {
  const entry = settings.hooks?.PreToolUse?.find((item) => item.matcher === matcher);
  expect(entry).toBeDefined();
  if (!entry) {
    throw new Error(`missing PreToolUse matcher: ${matcher}`);
  }
  return entry;
}

function firstCommand(entry: HookEntry): string {
  const command = entry.hooks?.[0]?.command;
  expect(command).toBeTruthy();
  if (!command) {
    throw new Error("hook command is missing");
  }
  return command;
}

describe("mission hook guardrails", () => {
  it("defines PreToolUse guardrails for write tools and risky bash", async () => {
    const settings = await readHooks();
    const writeGuard = findPreToolHook(settings, "Edit|Write|MultiEdit");
    const bashGuard = findPreToolHook(settings, "Bash");

    expect(writeGuard.description?.includes("active runnable task required")).toBe(true);
    expect(bashGuard.description?.includes("active runnable task required")).toBe(true);
    expect(firstCommand(writeGuard).includes("node -e")).toBe(true);
    expect(firstCommand(bashGuard).includes("node -e")).toBe(true);
  });

  it("blocks write tool when there is no active runnable task", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Edit|Write|MultiEdit"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-empty-"));
    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "README.md" } });

    const result = await runHookCommand(input, command, cwd);
    expect(result.code).not.toBe(0);
    expect(result.stderr.includes("active runnable task required")).toBe(true);
  });

  it("allows write tool when pending task exists in runtime state", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Edit|Write|MultiEdit"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-active-"));
    const taskDir = path.join(cwd, ".claude-plugin", "runtime", "bucket", "tasks", "mission-1");
    await mkdir(taskDir, { recursive: true });
    await writeFile(
      path.join(taskDir, "task-1.json"),
      JSON.stringify({
        missionId: "mission-1",
        taskId: "task-1",
        taskType: "work",
        role: "kimi",
        status: "pending",
        title: "do work",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      "utf8"
    );
    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "README.md" } });

    const result = await runHookCommand(input, command, cwd);

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr.trim()).toBe("");
  });
});
