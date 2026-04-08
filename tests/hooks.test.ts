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

async function seedMissionRuntimeState(options: {
  cwd: string;
  missionId: string;
  missionStatus?: string;
  tasks: Array<Record<string, unknown>>;
}): Promise<void> {
  const bucketDir = path.join(options.cwd, ".claude-plugin", "runtime", "bucket");
  const missionDir = path.join(bucketDir, "missions");
  const taskDir = path.join(bucketDir, "tasks", options.missionId);
  await mkdir(missionDir, { recursive: true });
  await mkdir(taskDir, { recursive: true });

  const now = new Date().toISOString();
  await writeFile(
    path.join(missionDir, `${options.missionId}.json`),
    JSON.stringify({
      missionId: options.missionId,
      workspaceHash: "bucket",
      workspaceRoot: options.cwd,
      status: options.missionStatus ?? "running",
      createdAt: now,
      updatedAt: now,
    }),
    "utf8"
  );

  await Promise.all(
    options.tasks.map((task, index) =>
      writeFile(
        path.join(taskDir, `task-${index + 1}.json`),
        JSON.stringify(task),
        "utf8"
      )
    )
  );
}

async function runHookCommand(
  input: string,
  command: string,
  cwd: string,
  env?: NodeJS.ProcessEnv
): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  return await new Promise((resolve, reject) => {
    const child = spawn("bash", ["-lc", command], {
      cwd,
      env: {
        ...process.env,
        ...env,
        CLAUDE_PLUGIN_ROOT: repoPath("plugins", "mission"),
      },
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
  it("defines PreToolUse guardrails for write tools, agent subagents, and risky bash", async () => {
    const settings = await readHooks();
    const writeGuard = findPreToolHook(settings, "Edit|Write|MultiEdit");
    const agentGuard = findPreToolHook(settings, "Agent|Task");
    const bashGuard = findPreToolHook(settings, "Bash");

    expect(writeGuard.description?.includes("active mission")).toBe(true);
    expect(agentGuard.description?.includes("active mission")).toBe(true);
    expect(bashGuard.description?.includes("active mission")).toBe(true);
    expect(firstCommand(writeGuard).includes('mission-guardrail.cjs" write')).toBe(true);
    expect(firstCommand(agentGuard).includes('mission-guardrail.cjs" agent')).toBe(true);
    expect(firstCommand(bashGuard).includes('mission-guardrail.cjs" risky-bash')).toBe(true);
  });

  it("allows write tool when there is no active mission", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Edit|Write|MultiEdit"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-empty-"));
    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "README.md" } });

    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr.trim()).toBe("");
  });

  it("blocks write tool when an active mission exists", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Edit|Write|MultiEdit"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-active-"));
    await seedMissionRuntimeState({
      cwd,
      missionId: "mission-1",
      tasks: [
        {
          missionId: "mission-1",
          taskId: "task-1",
          taskType: "work",
          role: "kimi",
          status: "pending",
          title: "do work",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "README.md" } });
    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).not.toBe(0);
    expect(result.stderr.includes("mission id: mission-1")).toBe(true);
    expect(result.stderr.includes("next task: task-1 (work/kimi) do work")).toBe(true);
    expect(result.stderr.includes("Run: /mission:resume mission-1")).toBe(true);
    expect(result.stderr.includes("Never use Claude Agent/Task subagents")).toBe(true);
  });

  it("allows Agent tool when there is no active mission", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Agent|Task"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-agent-empty-"));
    const input = JSON.stringify({
      tool_name: "Task",
      tool_input: { description: "should pass because no mission is active" },
    });

    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr.trim()).toBe("");
  });

  it("blocks Agent tool when an active mission exists", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Agent|Task"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-agent-active-"));
    await seedMissionRuntimeState({
      cwd,
      missionId: "mission-agent-1",
      tasks: [
        {
          missionId: "mission-agent-1",
          taskId: "task-work-1",
          taskType: "work",
          role: "kimi",
          status: "pending",
          title: "do work",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const input = JSON.stringify({
      tool_name: "Agent",
      tool_input: { description: "Implement directly with Claude subagent" },
    });
    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).not.toBe(0);
    expect(result.stderr.includes("mission id: mission-agent-1")).toBe(true);
    expect(result.stderr.includes("next task: task-work-1 (work/kimi) do work")).toBe(true);
    expect(result.stderr.includes("Never use Claude Agent/Task subagents")).toBe(true);
  });

  it("blocks write when validate is next and validator runner is missing", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Edit|Write|MultiEdit"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-validate-blocked-"));
    const now = new Date().toISOString();
    await seedMissionRuntimeState({
      cwd,
      missionId: "mission-validate-1",
      tasks: [
        {
          missionId: "mission-validate-1",
          taskId: "task-work-1",
          taskType: "work",
          role: "kimi",
          status: "succeeded",
          title: "done work",
          createdAt: now,
          updatedAt: now,
        },
        {
          missionId: "mission-validate-1",
          taskId: "task-validate-1",
          taskType: "validate",
          role: "codex",
          status: "pending",
          title: "validate work",
          createdAt: new Date(Date.now() + 1).toISOString(),
          updatedAt: new Date(Date.now() + 1).toISOString(),
        },
      ],
    });

    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "README.md" } });
    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).not.toBe(0);
    expect(result.stderr.includes("mission id: mission-validate-1")).toBe(true);
    expect(result.stderr.includes("next task: task-validate-1 (validate/codex) validate work")).toBe(true);
    expect(result.stderr.includes("Fix Codex login or MISSION_CODEX_VALIDATOR_RUNNER")).toBe(true);
  });

  it("blocks risky bash when an active mission exists", async () => {
    const settings = await readHooks();
    const command = firstCommand(findPreToolHook(settings, "Bash"));
    const cwd = await mkdtemp(path.join(tmpdir(), "mission-hooks-bash-active-"));
    const now = new Date().toISOString();
    await seedMissionRuntimeState({
      cwd,
      missionId: "mission-bash-1",
      tasks: [
        {
          missionId: "mission-bash-1",
          taskId: "task-work-1",
          taskType: "work",
          role: "kimi",
          status: "pending",
          title: "do work",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const input = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: "rm -rf ./tmp-output" },
    });
    const result = await runHookCommand(input, command, cwd, {
      CODEX_BINARY: path.join(cwd, "missing-codex"),
      MISSION_CODEX_VALIDATOR_RUNNER: "",
    });

    expect(result.code).not.toBe(0);
    expect(result.stderr.includes("mission id: mission-bash-1")).toBe(true);
    expect(result.stderr.includes("Run: /mission:resume mission-bash-1")).toBe(true);
  });
});
