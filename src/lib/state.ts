import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashWorkspaceRoot, resolveWorkspaceRoot } from "./workspace.js";
import type { MissionRecord, TaskRecord } from "../types/mission.js";

const MISSIONS_FILE = "missions.json";
const TASKS_FILE = "tasks.json";
const bucketWriteQueues = new Map<string, Promise<void>>();

type RuntimeStateStoreOptions = {
  workspaceRoot?: string;
  stateRoot?: string;
};

export type RuntimeStateStore = {
  workspaceRoot: string;
  workspaceHash: string;
  stateRoot: string;
  bucketDir: string;
  readMission: (missionId: string) => Promise<MissionRecord | null>;
  listMissions: () => Promise<MissionRecord[]>;
  upsertMission: (mission: MissionRecord) => Promise<void>;
  readTask: (missionId: string, taskId: string) => Promise<TaskRecord | null>;
  listTasks: (missionId: string) => Promise<TaskRecord[]>;
  upsertTask: (task: TaskRecord) => Promise<void>;
};

function sortByUpdatedAtDesc<T extends { updatedAt: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function sortByCreatedAtAsc<T extends { createdAt: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function readJsonArray<T>(filePath: string): Promise<T[]> {
  try {
    const content = await readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function writeJsonArray<T>(filePath: string, payload: T[]): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
}

async function withBucketWriteLock<T>(
  bucketDir: string,
  writer: () => Promise<T>
): Promise<T> {
  const tail = bucketWriteQueues.get(bucketDir) ?? Promise.resolve();
  const run = tail.catch(() => undefined).then(writer);
  const settled = run.then(
    () => undefined,
    () => undefined
  );
  bucketWriteQueues.set(bucketDir, settled);
  try {
    return await run;
  } finally {
    if (bucketWriteQueues.get(bucketDir) === settled) {
      bucketWriteQueues.delete(bucketDir);
    }
  }
}

function upsertById<T extends Record<K, string>, K extends keyof T>(
  records: T[],
  key: K,
  value: T
): T[] {
  const index = records.findIndex((record) => record[key] === value[key]);
  if (index >= 0) {
    const next = [...records];
    next[index] = value;
    return next;
  }
  return [...records, value];
}

export async function createRuntimeStateStore(
  options: RuntimeStateStoreOptions = {}
): Promise<RuntimeStateStore> {
  const workspaceRoot = options.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : await resolveWorkspaceRoot(process.cwd());
  const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
  const stateRoot = options.stateRoot
    ? path.resolve(options.stateRoot)
    : path.join(workspaceRoot, ".claude-plugin", "runtime");
  const bucketDir = path.join(stateRoot, workspaceHash);
  const missionsFile = path.join(bucketDir, MISSIONS_FILE);
  const tasksFile = path.join(bucketDir, TASKS_FILE);

  async function listMissions(): Promise<MissionRecord[]> {
    const missions = await readJsonArray<MissionRecord>(missionsFile);
    return sortByUpdatedAtDesc(missions);
  }

  async function readMission(missionId: string): Promise<MissionRecord | null> {
    const missions = await listMissions();
    return missions.find((mission) => mission.missionId === missionId) ?? null;
  }

  async function upsertMission(mission: MissionRecord): Promise<void> {
    await withBucketWriteLock(bucketDir, async () => {
      const missions = await readJsonArray<MissionRecord>(missionsFile);
      const next = sortByUpdatedAtDesc(
        upsertById(missions, "missionId", {
          ...mission,
          workspaceRoot,
          workspaceHash,
        })
      );
      await writeJsonArray(missionsFile, next);
    });
  }

  async function readAllTasks(): Promise<TaskRecord[]> {
    return readJsonArray<TaskRecord>(tasksFile);
  }

  async function listTasks(missionId: string): Promise<TaskRecord[]> {
    const tasks = await readAllTasks();
    return sortByCreatedAtAsc(tasks.filter((task) => task.missionId === missionId));
  }

  async function readTask(
    missionId: string,
    taskId: string
  ): Promise<TaskRecord | null> {
    const tasks = await listTasks(missionId);
    return tasks.find((task) => task.taskId === taskId) ?? null;
  }

  async function upsertTask(task: TaskRecord): Promise<void> {
    await withBucketWriteLock(bucketDir, async () => {
      const tasks = await readAllTasks();
      const key = `${task.missionId}::${task.taskId}`;
      const withKeys = tasks.map((record) => ({
        key: `${record.missionId}::${record.taskId}`,
        value: record,
      }));
      const index = withKeys.findIndex((entry) => entry.key === key);
      if (index >= 0) {
        withKeys[index] = { key, value: task };
      } else {
        withKeys.push({ key, value: task });
      }

      await writeJsonArray(
        tasksFile,
        withKeys.map((entry) => entry.value)
      );
    });
  }

  await mkdir(bucketDir, { recursive: true });

  return {
    workspaceRoot,
    workspaceHash,
    stateRoot,
    bucketDir,
    readMission,
    listMissions,
    upsertMission,
    readTask,
    listTasks,
    upsertTask,
  };
}
