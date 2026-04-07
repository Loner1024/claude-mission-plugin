import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createRuntimeStateStore } from "../src/lib/state.js";
import { repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

describe("runtime cancel command", () => {
  it("reconciles unfinished tasks to canceled", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-cancel-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot });
    const missionId = "mission-cancel-1";

    await store.upsertMission({
      missionId,
      workspaceHash: store.workspaceHash,
      workspaceRoot: store.workspaceRoot,
      status: "running",
      createdAt: "2026-04-08T00:00:00.000Z",
      updatedAt: "2026-04-08T00:00:00.000Z",
    });

    await store.upsertTask({
      missionId,
      taskId: "task-running",
      taskType: "work",
      role: "kimi",
      status: "running",
      title: "running task",
      createdAt: "2026-04-08T00:00:01.000Z",
      updatedAt: "2026-04-08T00:00:01.000Z",
    });
    await store.upsertTask({
      missionId,
      taskId: "task-pending",
      taskType: "work",
      role: "kimi",
      status: "pending",
      title: "pending task",
      createdAt: "2026-04-08T00:00:02.000Z",
      updatedAt: "2026-04-08T00:00:02.000Z",
    });
    await store.upsertTask({
      missionId,
      taskId: "task-blocked",
      taskType: "validate",
      role: "codex",
      status: "blocked",
      title: "blocked task",
      createdAt: "2026-04-08T00:00:03.000Z",
      updatedAt: "2026-04-08T00:00:03.000Z",
    });
    await store.upsertTask({
      missionId,
      taskId: "task-done",
      taskType: "validate",
      role: "codex",
      status: "succeeded",
      title: "done task",
      createdAt: "2026-04-08T00:00:04.000Z",
      updatedAt: "2026-04-08T00:00:04.000Z",
    });

    await execFileAsync(process.execPath, ["run", repoPath("src", "main.ts"), "cancel", missionId], {
      cwd: workspaceRoot,
    });

    const mission = await store.readMission(missionId);
    expect(mission?.status).toBe("canceled");

    const taskRunning = await store.readTask(missionId, "task-running");
    const taskPending = await store.readTask(missionId, "task-pending");
    const taskBlocked = await store.readTask(missionId, "task-blocked");
    const taskDone = await store.readTask(missionId, "task-done");

    expect(taskRunning?.status).toBe("canceled");
    expect(taskPending?.status).toBe("canceled");
    expect(taskBlocked?.status).toBe("canceled");
    expect(taskDone?.status).toBe("succeeded");
  });

  it("does not rewrite a terminal mission to canceled", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-cancel-terminal-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot });
    const missionId = "mission-cancel-terminal";

    await store.upsertMission({
      missionId,
      workspaceHash: store.workspaceHash,
      workspaceRoot: store.workspaceRoot,
      status: "succeeded",
      createdAt: "2026-04-08T00:10:00.000Z",
      updatedAt: "2026-04-08T00:10:00.000Z",
      result: {
        summary: "done",
      },
    });

    await store.upsertTask({
      missionId,
      taskId: "task-done",
      taskType: "validate",
      role: "codex",
      status: "succeeded",
      title: "done task",
      createdAt: "2026-04-08T00:10:01.000Z",
      updatedAt: "2026-04-08T00:10:01.000Z",
    });

    const command = await execFileAsync(
      process.execPath,
      ["run", repoPath("src", "main.ts"), "cancel", missionId],
      {
        cwd: workspaceRoot,
      }
    );

    const mission = await store.readMission(missionId);
    const task = await store.readTask(missionId, "task-done");

    expect(command.stdout.includes("already succeeded")).toBe(true);
    expect(mission?.status).toBe("succeeded");
    expect(task?.status).toBe("succeeded");
  });
});
