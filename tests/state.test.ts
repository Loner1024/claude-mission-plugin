import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { createRuntimeStateStore } from "../src/lib/state.js";
import type { MissionRecord, TaskRecord } from "../src/types/mission.js";
import { repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

function hashWorkspace(workspaceRoot: string): string {
  return createHash("sha256").update(path.resolve(workspaceRoot)).digest("hex");
}

function makeMission(partial: Partial<MissionRecord> = {}): MissionRecord {
  return {
    missionId: "mission-1",
    workspaceHash: "workspace-hash",
    workspaceRoot: "/tmp/ws",
    status: "running",
    createdAt: "2026-04-08T00:00:00.000Z",
    updatedAt: "2026-04-08T00:00:00.000Z",
    ...partial,
  };
}

function makeTask(partial: Partial<TaskRecord> = {}): TaskRecord {
  return {
    missionId: "mission-1",
    taskId: "task-1",
    taskType: "work",
    role: "kimi",
    status: "pending",
    title: "do work",
    createdAt: "2026-04-08T00:00:00.000Z",
    updatedAt: "2026-04-08T00:00:00.000Z",
    ...partial,
  };
}

describe("runtime state store", () => {
  it("persists missions and tasks in separated files under workspace hash buckets", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceA = await mkdtemp(path.join(os.tmpdir(), "mission-ws-a-"));
    const workspaceB = await mkdtemp(path.join(os.tmpdir(), "mission-ws-b-"));

    const storeA = await createRuntimeStateStore({
      workspaceRoot: workspaceA,
      stateRoot,
    });
    const storeB = await createRuntimeStateStore({
      workspaceRoot: workspaceB,
      stateRoot,
    });

    await storeA.upsertMission(
      makeMission({
        missionId: "shared-mission-id",
        workspaceRoot: workspaceA,
        workspaceHash: hashWorkspace(workspaceA),
      })
    );
    await storeB.upsertMission(
      makeMission({
        missionId: "shared-mission-id",
        workspaceRoot: workspaceB,
        workspaceHash: hashWorkspace(workspaceB),
      })
    );

    await storeA.upsertTask(
      makeTask({
        missionId: "shared-mission-id",
        taskId: "task-a",
      })
    );
    await storeB.upsertTask(
      makeTask({
        missionId: "shared-mission-id",
        taskId: "task-b",
      })
    );

    const missionsA = await storeA.listMissions();
    const missionsB = await storeB.listMissions();
    expect(missionsA.length).toBe(1);
    expect(missionsB.length).toBe(1);
    expect(missionsA[0].workspaceRoot).toBe(workspaceA);
    expect(missionsB[0].workspaceRoot).toBe(workspaceB);

    const tasksA = await storeA.listTasks("shared-mission-id");
    const tasksB = await storeB.listTasks("shared-mission-id");
    expect(tasksA.length).toBe(1);
    expect(tasksB.length).toBe(1);
    expect(tasksA[0].taskId).toBe("task-a");
    expect(tasksB[0].taskId).toBe("task-b");
  });

  it("upserts by id and keeps latest task and mission payload", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-ws-"));

    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const workspaceHash = hashWorkspace(workspaceRoot);

    await store.upsertMission(
      makeMission({
        missionId: "mission-2",
        workspaceRoot,
        workspaceHash,
        status: "pending",
        updatedAt: "2026-04-08T00:00:00.000Z",
      })
    );
    await store.upsertMission(
      makeMission({
        missionId: "mission-2",
        workspaceRoot,
        workspaceHash,
        status: "running",
        updatedAt: "2026-04-08T00:01:00.000Z",
      })
    );

    await store.upsertTask(
      makeTask({
        missionId: "mission-2",
        taskId: "task-2",
        status: "pending",
        updatedAt: "2026-04-08T00:00:00.000Z",
      })
    );
    await store.upsertTask(
      makeTask({
        missionId: "mission-2",
        taskId: "task-2",
        status: "running",
        updatedAt: "2026-04-08T00:01:00.000Z",
      })
    );

    const mission = await store.readMission("mission-2");
    expect(mission?.status).toBe("running");

    const tasks = await store.listTasks("mission-2");
    expect(tasks.length).toBe(1);
    expect(tasks[0].status).toBe("running");
  });

  it("reads task by mission id and task id", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });

    await store.upsertTask(
      makeTask({
        missionId: "mission-3",
        taskId: "task-read",
        status: "running",
      })
    );

    const found = await store.readTask("mission-3", "task-read");
    const missing = await store.readTask("mission-3", "task-missing");

    expect(found?.taskId).toBe("task-read");
    expect(found?.status).toBe("running");
    expect(missing).toBeNull();
  });

  it("keeps all task writes under concurrent upsert calls", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const missionId = "mission-concurrent";
    const total = 20;

    await Promise.all(
      Array.from({ length: total }, (_, index) =>
        store.upsertTask(
          makeTask({
            missionId,
            taskId: `task-${index}`,
            createdAt: `2026-04-08T00:00:${String(index).padStart(2, "0")}.000Z`,
            updatedAt: `2026-04-08T00:00:${String(index).padStart(2, "0")}.000Z`,
          })
        )
      )
    );

    const tasks = await store.listTasks(missionId);
    expect(tasks.length).toBe(total);
    for (let index = 0; index < total; index += 1) {
      const task = await store.readTask(missionId, `task-${index}`);
      expect(task?.taskId).toBe(`task-${index}`);
    }
  });

  it("keeps tasks from concurrent upserts across independent processes", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-ws-"));
    const missionId = "mission-cross-process";
    const total = 12;
    const writerScript = repoPath("tests", "fixtures", "upsert-task.ts");

    await Promise.all(
      Array.from({ length: total }, (_, index) =>
        execFileAsync("bun", [
          writerScript,
          workspaceRoot,
          stateRoot,
          missionId,
          `task-proc-${index}`,
          `2026-04-08T00:01:${String(index).padStart(2, "0")}.000Z`,
        ])
      )
    );

    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const tasks = await store.listTasks(missionId);
    expect(tasks.length).toBe(total);

    for (let index = 0; index < total; index += 1) {
      const task = await store.readTask(missionId, `task-proc-${index}`);
      expect(task?.taskId).toBe(`task-proc-${index}`);
    }
  });

  it("persists provider selection in the workspace hash bucket", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-store-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });

    expect(await store.readProviderSelection()).toBeNull();

    await store.upsertProviderSelection({
      worker: "kimi",
      validator: "codex",
    });

    expect(await store.readProviderSelection()).toEqual({
      worker: "kimi",
      validator: "codex",
    });

    const persisted = JSON.parse(
      await readFile(path.join(stateRoot, store.workspaceHash, "provider-selection.json"), "utf8")
    );
    expect(persisted).toEqual({
      worker: "kimi",
      validator: "codex",
    });
  });
});
