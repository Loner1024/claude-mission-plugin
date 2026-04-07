import { createRuntimeStateStore } from "../../src/lib/state.js";

async function run(): Promise<void> {
  const [workspaceRoot, stateRoot, missionId, taskId, timestamp] =
    process.argv.slice(2);
  if (!workspaceRoot || !stateRoot || !missionId || !taskId || !timestamp) {
    throw new Error("usage: upsert-task <workspaceRoot> <stateRoot> <missionId> <taskId> <timestamp>");
  }

  const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
  await store.upsertTask({
    missionId,
    taskId,
    taskType: "work",
    role: "kimi",
    status: "pending",
    title: `task ${taskId}`,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

void run();
