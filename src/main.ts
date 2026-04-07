#!/usr/bin/env node

import { createRuntimeStateStore } from "./lib/state.js";
import { renderMissionStatus } from "./lib/render.js";
import { KimiCliWorkerAdapter } from "./adapters/kimi-worker.js";
import type { TaskRecord } from "./types/mission.js";

function parseStdinArgument(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseArgs(argv: string[]): Promise<{ subcommand: string; args: string[] }> {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    throw new Error("mission runtime bootstrap requires a subcommand");
  }

  const stdinFlagIndex = rest.indexOf("--stdin");
  if (stdinFlagIndex < 0) {
    return { subcommand, args: rest };
  }

  const before = rest.slice(0, stdinFlagIndex);
  const after = rest.slice(stdinFlagIndex + 1);
  const stdinPayload = await readStdin();
  const stdinArgs = parseStdinArgument(stdinPayload);
  return { subcommand, args: [...before, ...stdinArgs, ...after] };
}

async function renderSetup(): Promise<string> {
  const kimiAdapter = new KimiCliWorkerAdapter();
  const kimiAvailability = await kimiAdapter.inspectAvailability();
  const kimiLine = kimiAvailability.available
    ? `- kimi worker: available (local cli, ${kimiAvailability.message})`
    : `- kimi worker: unavailable (local cli, ${kimiAvailability.message})`;

  return [
    "Mission runtime setup",
    "Providers:",
    "- claude orchestrator: available (runtime-local)",
    kimiLine,
    "- codex validator: pending adapter implementation",
  ].join("\n");
}

async function runStatus(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId
    ? await store.readMission(missionId)
    : (await store.listMissions())[0] ?? null;

  if (!mission) {
    return "No mission found in current workspace.";
  }

  const tasks = await store.listTasks(mission.missionId);
  return renderMissionStatus({ mission, tasks });
}

async function runResult(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId
    ? await store.readMission(missionId)
    : (await store.listMissions())[0] ?? null;

  if (!mission) {
    return "No mission result available yet.";
  }
  if (!mission.result?.summary) {
    return `Mission ${mission.missionId} has no result yet.`;
  }
  return `Mission ${mission.missionId} result: ${mission.result.summary}`;
}

async function runCancel(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  if (!missionId) {
    return "cancel requires a mission id.";
  }

  const mission = await store.readMission(missionId);
  if (!mission) {
    return `Mission ${missionId} not found; nothing canceled.`;
  }

  const now = new Date().toISOString();
  const tasks = await store.listTasks(missionId);
  const pendingStatuses = new Set<TaskRecord["status"]>([
    "pending",
    "running",
    "blocked",
  ]);
  const unfinishedTasks = tasks.filter((task) => pendingStatuses.has(task.status));

  await Promise.all(
    unfinishedTasks.map((task) =>
      store.upsertTask({
        ...task,
        status: "canceled",
        updatedAt: now,
      })
    )
  );

  await store.upsertMission({
    ...mission,
    status: "canceled",
    updatedAt: now,
  });
  return `Mission ${missionId} canceled.`;
}

export default async function main(
  argv: string[] = process.argv.slice(2)
): Promise<void> {
  try {
    const { subcommand, args } = await parseArgs(argv);

    if (subcommand === "setup") {
      console.log(await renderSetup());
      return;
    }
    if (subcommand === "status") {
      console.log(await runStatus(args));
      return;
    }
    if (subcommand === "result") {
      console.log(await runResult(args));
      return;
    }
    if (subcommand === "cancel") {
      console.log(await runCancel(args));
      return;
    }
    if (subcommand === "start" || subcommand === "resume") {
      console.log(`${subcommand} is scaffolded but not implemented in runtime.`);
      return;
    }

    console.error(`unsupported subcommand: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}

void main();
