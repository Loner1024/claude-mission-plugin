import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeMissionProviderSelection } from "./providers.js";
import { hashWorkspaceRoot, resolveWorkspaceRoot } from "./workspace.js";
import type { MissionRecord, TaskRecord } from "../types/mission.js";
import type { MissionProviderSelection } from "../types/providers.js";

const MISSIONS_DIR = "missions";
const TASKS_DIR = "tasks";
const PROVIDER_SELECTION_FILE = "provider-selection.json";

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
  upsertTasks: (tasks: TaskRecord[]) => Promise<void>;
  readProviderSelection: () => Promise<MissionProviderSelection | null>;
  getProviderSelection: () => Promise<MissionProviderSelection>;
  upsertProviderSelection: (selection: MissionProviderSelection) => Promise<void>;
};

function sortByUpdatedAtDesc<T extends { updatedAt: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function sortByCreatedAtAsc<T extends { createdAt: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

async function readJsonRecord<T>(filePath: string): Promise<T | null> {
  try {
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function listJsonRecords<T>(dirPath: string): Promise<T[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(dirPath, entry.name));
    const records = await Promise.all(files.map((file) => readJsonRecord<T>(file)));
    const result: T[] = [];
    for (const record of records) {
      if (record !== null) {
        result.push(record);
      }
    }
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function writeJsonRecord<T>(filePath: string, payload: T): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
}

function missionRecordFile(bucketDir: string, missionId: string): string {
  return path.join(bucketDir, MISSIONS_DIR, `${encodeId(missionId)}.json`);
}

function missionTasksDir(bucketDir: string, missionId: string): string {
  return path.join(bucketDir, TASKS_DIR, encodeId(missionId));
}

function taskRecordFile(
  bucketDir: string,
  missionId: string,
  taskId: string
): string {
  return path.join(missionTasksDir(bucketDir, missionId), `${encodeId(taskId)}.json`);
}

function providerSelectionFile(bucketDir: string): string {
  return path.join(bucketDir, PROVIDER_SELECTION_FILE);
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

  async function listMissions(): Promise<MissionRecord[]> {
    const missions = await listJsonRecords<MissionRecord>(
      path.join(bucketDir, MISSIONS_DIR)
    );
    return sortByUpdatedAtDesc(missions);
  }

  async function readMission(missionId: string): Promise<MissionRecord | null> {
    return readJsonRecord<MissionRecord>(missionRecordFile(bucketDir, missionId));
  }

  async function upsertMission(mission: MissionRecord): Promise<void> {
    await writeJsonRecord(missionRecordFile(bucketDir, mission.missionId), {
      ...mission,
      workspaceRoot,
      workspaceHash,
    });
  }

  async function listTasks(missionId: string): Promise<TaskRecord[]> {
    const tasks = await listJsonRecords<TaskRecord>(missionTasksDir(bucketDir, missionId));
    return sortByCreatedAtAsc(tasks);
  }

  async function readTask(
    missionId: string,
    taskId: string
  ): Promise<TaskRecord | null> {
    return readJsonRecord<TaskRecord>(taskRecordFile(bucketDir, missionId, taskId));
  }

  async function upsertTask(task: TaskRecord): Promise<void> {
    await writeJsonRecord(taskRecordFile(bucketDir, task.missionId, task.taskId), task);
  }

  async function upsertTasks(tasks: TaskRecord[]): Promise<void> {
    await Promise.all(tasks.map((task) => upsertTask(task)));
  }

  async function readProviderSelection(): Promise<MissionProviderSelection | null> {
    const record = await readJsonRecord<MissionProviderSelection>(providerSelectionFile(bucketDir));
    return record ? normalizeMissionProviderSelection(record) : null;
  }

  async function getProviderSelection(): Promise<MissionProviderSelection> {
    return normalizeMissionProviderSelection(await readProviderSelection());
  }

  async function upsertProviderSelection(
    selection: MissionProviderSelection
  ): Promise<void> {
    await writeJsonRecord(
      providerSelectionFile(bucketDir),
      normalizeMissionProviderSelection(selection)
    );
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
    upsertTasks,
    readProviderSelection,
    getProviderSelection,
    upsertProviderSelection,
  };
}
