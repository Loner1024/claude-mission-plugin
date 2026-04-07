#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createRuntimeStateStore } from "./lib/state.js";
import { renderMissionStatus } from "./lib/render.js";
import { KimiCliWorkerAdapter } from "./adapters/kimi-worker.js";
import { CodexAppServerValidatorAdapter } from "./adapters/codex-validator.js";
import type { StartValidationInput } from "./adapters/validator.js";
import type { TaskRecord } from "./types/mission.js";
import {
  bootstrapMission,
  getMissionExecutionState,
  missionNeedsValidationSupport,
  resumeMission,
} from "./orchestrator/runner.js";

const VALIDATOR_RUNNER_ENV = "MISSION_CODEX_VALIDATOR_RUNNER";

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
  const validatorRunner = configuredValidatorRunner();
  const validatorLine = validatorRunner
    ? `- codex validator: available (runner: ${validatorRunner})`
    : `- codex validator: unavailable (set ${VALIDATOR_RUNNER_ENV} to a local runner script or binary)`;

  return [
    "Mission runtime setup",
    "Providers:",
    "- claude orchestrator: available (runtime-local)",
    kimiLine,
    validatorLine,
  ].join("\n");
}

function configuredValidatorRunner(): string | null {
  const candidate = process.env[VALIDATOR_RUNNER_ENV]?.trim();
  return candidate ? candidate : null;
}

function resolveValidatorRunnerCommand(): { command: string; args: string[] } | null {
  const runner = configuredValidatorRunner();
  if (!runner) {
    return null;
  }

  if (/\.(?:[cm]?js|ts)$/i.test(runner)) {
    return {
      command: "bun",
      args: [runner],
    };
  }

  return {
    command: runner,
    args: [],
  };
}

async function runConfiguredValidatorSession(
  input: StartValidationInput
): Promise<unknown> {
  const command = resolveValidatorRunnerCommand();
  if (!command) {
    throw new Error(`validator runner is not configured: set ${VALIDATOR_RUNNER_ENV}`);
  }

  const child = spawn(command.command, command.args, {
    cwd: input.cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  child.stdout?.on("data", (chunk: Buffer) => {
    stdoutChunks.push(Buffer.from(chunk));
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrChunks.push(Buffer.from(chunk));
  });

  const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal }));
      child.stdin?.end(`${JSON.stringify(input)}\n`);
    }
  );

  const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
  const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
  if (exitResult.code !== 0) {
    throw new Error(
      stderr ||
        `validator runner exited with code ${exitResult.code}${
          exitResult.signal ? ` (${exitResult.signal})` : ""
        }`
    );
  }
  if (!stdout) {
    throw new Error("validator runner returned no output");
  }

  return JSON.parse(stdout);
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
  if (mission.status === "succeeded" || mission.status === "failed" || mission.status === "canceled") {
    return `Mission ${missionId} already ${mission.status}; nothing canceled.`;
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

async function runStart(args: string[]): Promise<string> {
  const prompt = args.join(" ").trim();
  const store = await createRuntimeStateStore();
  const result = await bootstrapMission({
    prompt,
    store,
  });

  return [
    `Mission bootstrapped: ${result.mission.missionId}`,
    ...result.tasks.map(
      (task) => `- ${task.taskId} (${task.taskType}/${task.role}) ${task.status}`
    ),
    "Use `/mission:status` to inspect progress and `/mission:resume <mission-id>` to advance one task.",
  ].join("\n");
}

async function runResume(args: string[]): Promise<string> {
  const missionId = args[0];
  if (!missionId) {
    return "resume requires a mission id.";
  }

  const store = await createRuntimeStateStore();
  const execution = await getMissionExecutionState(store, missionId);
  const validatorRunner = configuredValidatorRunner();
  if (missionNeedsValidationSupport(execution.nextTask) && !validatorRunner) {
    return [
      `Mission ${missionId} is blocked on validate task ${execution.nextTask!.taskId}.`,
      `Set ${VALIDATOR_RUNNER_ENV} to a local validator runner script or binary to continue.`,
      renderMissionStatus({
        mission: execution.mission,
        tasks: execution.tasks,
      }),
    ].join("\n");
  }

  const worker = new KimiCliWorkerAdapter();
  const validator = new CodexAppServerValidatorAdapter({
    runSession: validatorRunner ? runConfiguredValidatorSession : undefined,
  });
  const result = await resumeMission({
    missionId,
    store,
    worker,
    validator,
  });

  if (!result.advancedTask) {
    return [
      `Mission ${missionId} has no executable task to advance.`,
      renderMissionStatus({
        mission: result.mission,
        tasks: result.tasks,
      }),
    ].join("\n");
  }

  const lines = [
    `Advanced task: ${result.advancedTask.taskId} (${result.advancedTask.taskType}/${result.advancedTask.role}) -> ${result.advancedTask.status}`,
  ];
  if (result.createdTasks.length > 0) {
    lines.push(
      ...result.createdTasks.map(
        (task) => `Queued task: ${task.taskId} (${task.taskType}/${task.role}) ${task.status}`
      )
    );
  }
  lines.push(
    renderMissionStatus({
      mission: result.mission,
      tasks: result.tasks,
    })
  );
  return lines.join("\n");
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
    if (subcommand === "start") {
      console.log(await runStart(args));
      return;
    }
    if (subcommand === "resume") {
      console.log(await runResume(args));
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
