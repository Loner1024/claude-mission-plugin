import { randomUUID } from "node:crypto";
import type { WorkerAdapter } from "../adapters/worker.js";
import type {
  ValidationJobRecord,
  ValidationSummary,
  ValidatorAdapter,
} from "../adapters/validator.js";
import type { RuntimeStateStore } from "../lib/state.js";
import { normalizeMissionProviderSelection } from "../lib/providers.js";
import type { JobRecord } from "../types/job.js";
import type { MissionRecord, TaskRecord } from "../types/mission.js";
import type { MissionProviderSelection } from "../types/providers.js";
import {
  buildMilestoneTasks,
  buildMissionPlan,
  parseTaskDetail,
  queueFollowUpAfterValidation,
} from "./plan.js";

type Clock = () => string;

export type BootstrapMissionInput = {
  prompt: string;
  store: RuntimeStateStore;
  providers?: MissionProviderSelection;
  now?: Clock;
};

export type BootstrapMissionResult = {
  mission: MissionRecord;
  tasks: TaskRecord[];
};

export type ResumeMissionInput = {
  missionId: string;
  store: RuntimeStateStore;
  worker: WorkerAdapter;
  validator: ValidatorAdapter;
  now?: Clock;
};

export type ResumeMissionResult = {
  mission: MissionRecord;
  tasks: TaskRecord[];
  advancedTask: TaskRecord | null;
  createdTasks: TaskRecord[];
  nextTask: TaskRecord | null;
};

const TERMINAL_MISSION_STATUSES = new Set<MissionRecord["status"]>([
  "succeeded",
  "failed",
  "canceled",
]);

const BLOCKING_TASK_STATUSES = new Set<TaskRecord["status"]>([
  "pending",
  "running",
  "blocked",
]);

const TERMINAL_TASK_STATUSES = new Set<TaskRecord["status"]>([
  "succeeded",
  "failed",
  "canceled",
]);

function createMissionId(): string {
  return `mission-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

function clock(now?: Clock): string {
  return (now ?? (() => new Date().toISOString()))();
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serializeTaskDetail(detail: Record<string, unknown>): string {
  return JSON.stringify(detail, null, 2);
}

function taskPrompt(task: TaskRecord): string {
  return parseTaskDetail(task.detail)?.prompt?.trim() || task.title;
}

function summarizeValidation(summary: ValidationSummary): string {
  if (summary.findings.length === 0) {
    return summary.summary;
  }
  return [
    summary.summary,
    ...summary.findings.map((finding, index) => {
      const filePart =
        finding.file && finding.line
          ? ` (${finding.file}:${finding.line})`
          : finding.file
          ? ` (${finding.file})`
          : "";
      return `${index + 1}. [${finding.severity}] ${finding.title}${filePart}: ${finding.detail}`;
    }),
  ].join("\n");
}

function createValidateTaskFromWork(
  missionId: string,
  sourceTask: TaskRecord,
  output: string | undefined,
  providers: MissionProviderSelection,
  now: string
): TaskRecord {
  const detail = parseTaskDetail(sourceTask.detail);
  const milestoneIndex = detail?.milestoneIndex;
  const milestoneCount = detail?.milestoneCount;
  const milestoneTitle = detail?.milestoneTitle;
  const repairIteration = detail?.repairIteration;
  const prompt = [
    "Mission validator task (validate): review the latest completed work for the current milestone.",
    detail?.missionGoal ? `Mission goal: ${detail.missionGoal}` : "",
    milestoneTitle ? `Current milestone: ${milestoneTitle}` : "",
    milestoneIndex && milestoneCount
      ? `Milestone progress: ${milestoneIndex}/${milestoneCount}`
      : "",
    `Source task: ${sourceTask.taskId}`,
    output ? `Worker output:\n${output}` : "Worker output was not captured.",
    detail?.prompt ? `Original worker prompt:\n${detail.prompt}` : "",
    "",
    "Output contract:",
    "- Return validationSummary with verdict, summary, and findings.",
    "- Use verdict pass only when no actionable issues remain.",
    "- Use verdict warning for non-blocking follow-ups.",
    "- Use verdict fail for blocking defects that require repair.",
    "- Include file and line when possible for each finding.",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    missionId,
    taskId: `validate-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
    taskType: "validate",
    role: providers.validator,
    status: "pending",
    title:
      milestoneIndex && milestoneCount && milestoneTitle
        ? `Validate milestone ${milestoneIndex}/${milestoneCount}${repairIteration ? ` repair ${repairIteration}` : ""}: ${milestoneTitle}`
        : "Validate repaired work",
    detail: serializeTaskDetail({
      prompt,
      sourceTaskId: sourceTask.taskId,
      workerOutput: output,
      missionGoal: detail?.missionGoal,
      milestoneIndex,
      milestoneCount,
      milestoneTitle,
      repairIteration,
    }),
    createdAt: now,
    updatedAt: now,
  };
}

function nextExecutableTask(tasks: TaskRecord[]): TaskRecord | null {
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    if (task.status !== "pending") {
      continue;
    }

    const hasBlockingPreviousTask = tasks
      .slice(0, index)
      .some((candidate) => BLOCKING_TASK_STATUSES.has(candidate.status));
    if (hasBlockingPreviousTask) {
      return null;
    }

    return task;
  }

  return null;
}

function queuePlannedMilestoneTasks(
  mission: MissionRecord,
  providers: MissionProviderSelection,
  now: string
): { mission: MissionRecord; createdTasks: TaskRecord[] } {
  const plan = mission.plan;
  if (!plan || plan.nextMilestoneIndex >= plan.milestones.length) {
    return {
      mission: {
        ...mission,
        status: "running",
        updatedAt: now,
      },
      createdTasks: [],
    };
  }

  const createdTasks = buildMilestoneTasks(mission.missionId, plan, plan.nextMilestoneIndex, {
    now,
    providers,
  });

  return {
    mission: {
      ...mission,
      status: "running",
      updatedAt: now,
      plan: {
        ...plan,
        nextMilestoneIndex: plan.nextMilestoneIndex + 1,
      },
    },
    createdTasks,
  };
}

async function persistMissionAndTasks(
  store: RuntimeStateStore,
  mission: MissionRecord,
  tasks: TaskRecord[]
): Promise<void> {
  await store.upsertMission(mission);
  await store.upsertTasks(tasks);
}

async function completeMission(
  store: RuntimeStateStore,
  mission: MissionRecord,
  status: MissionRecord["status"],
  summary: string,
  now: string
): Promise<MissionRecord> {
  const nextMission: MissionRecord = {
    ...mission,
    status,
    updatedAt: now,
    result: {
      summary,
      finishedAt: now,
    },
  };
  await store.upsertMission(nextMission);
  return nextMission;
}

function withTaskJobDetail(task: TaskRecord, job: JobRecord | ValidationJobRecord, now: string): TaskRecord {
  const previous = parseTaskDetail(task.detail);

  return {
    ...task,
    updatedAt: now,
    detail: serializeTaskDetail({
      ...previous,
      prompt: taskPrompt(task),
      jobId: job.id,
      jobStatus: job.status,
      error: job.error,
      workerOutput: job.output?.rawText,
      validationSummary:
        "validationSummary" in job ? job.validationSummary : previous?.validationSummary,
    }),
  };
}

function withTaskErrorDetail(task: TaskRecord, error: unknown, now: string): TaskRecord {
  const previous = parseTaskDetail(task.detail);

  return {
    ...task,
    updatedAt: now,
    detail: serializeTaskDetail({
      ...previous,
      prompt: taskPrompt(task),
      error: toErrorMessage(error),
    }),
  };
}

export async function bootstrapMission(
  input: BootstrapMissionInput
): Promise<BootstrapMissionResult> {
  const normalizedPrompt = input.prompt.trim();
  if (!normalizedPrompt) {
    throw new Error("start requires a mission prompt.");
  }

  const now = clock(input.now);
  const providers = normalizeMissionProviderSelection(input.providers);
  const plan = buildMissionPlan(normalizedPrompt);
  const mission: MissionRecord = {
    missionId: createMissionId(),
    workspaceHash: input.store.workspaceHash,
    workspaceRoot: input.store.workspaceRoot,
    providers,
    plan,
    status: "running",
    createdAt: now,
    updatedAt: now,
  };
  const tasks = buildMilestoneTasks(mission.missionId, plan, 0, { now, providers });
  await persistMissionAndTasks(input.store, mission, tasks);

  return {
    mission,
    tasks,
  };
}

export async function getMissionExecutionState(
  store: RuntimeStateStore,
  missionId: string
): Promise<{ mission: MissionRecord; tasks: TaskRecord[]; nextTask: TaskRecord | null }> {
  const mission = await store.readMission(missionId);
  if (!mission) {
    throw new Error(`Mission ${missionId} not found.`);
  }

  const tasks = await store.listTasks(missionId);
  return {
    mission,
    tasks,
    nextTask: nextExecutableTask(tasks),
  };
}

async function runWorkTask(
  mission: MissionRecord,
  tasks: TaskRecord[],
  task: TaskRecord,
  input: ResumeMissionInput,
  now: string
): Promise<ResumeMissionResult> {
  const runningTask: TaskRecord = {
    ...task,
    status: "running",
    updatedAt: now,
  };
  await input.store.upsertTask(runningTask);

  let job: JobRecord;
  try {
    const start = await input.worker.startTask({
      missionId: mission.missionId,
      workspaceRoot: input.store.workspaceRoot,
      cwd: input.store.workspaceRoot,
      prompt: taskPrompt(task),
    });
    job = await input.worker.getTaskResult(start.jobId);
  } catch (error) {
    const finishedAt = clock(input.now);
    const failedTask: TaskRecord = {
      ...withTaskErrorDetail(runningTask, error, finishedAt),
      status: "failed",
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(
      input.store,
      mission,
      "failed",
      `Work task ${task.taskId} failed: ${toErrorMessage(error)}`,
      finishedAt
    );
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null,
    };
  }

  const finishedAt = clock(input.now);

  if (job.status !== "completed") {
    const failedTask: TaskRecord = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "failed",
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(
      input.store,
      mission,
      "failed",
      `Work task ${task.taskId} failed: ${job.error ?? job.status}`,
      finishedAt
    );
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null,
    };
  }

  const succeededTask: TaskRecord = {
    ...withTaskJobDetail(runningTask, job, finishedAt),
    status: "succeeded",
  };
  const providers = normalizeMissionProviderSelection(mission.providers);
  const currentIndex = tasks.findIndex((candidate) => candidate.taskId === task.taskId);
  const existingNextValidate = tasks
    .slice(currentIndex + 1)
    .find((candidate) => candidate.taskType === "validate" && candidate.status === "pending");
  const createdTasks = existingNextValidate
    ? []
    : [
        createValidateTaskFromWork(
          mission.missionId,
          succeededTask,
          job.output?.rawText,
          providers,
          finishedAt
        ),
      ];

  const runningMission: MissionRecord = {
    ...mission,
    status: "running",
    updatedAt: finishedAt,
  };
  await persistMissionAndTasks(input.store, runningMission, [succeededTask, ...createdTasks]);
  const latestTasks = await input.store.listTasks(mission.missionId);

  return {
    mission: runningMission,
    tasks: latestTasks,
    advancedTask: succeededTask,
    createdTasks,
    nextTask: nextExecutableTask(latestTasks),
  };
}

async function runValidateTask(
  mission: MissionRecord,
  task: TaskRecord,
  input: ResumeMissionInput,
  now: string
): Promise<ResumeMissionResult> {
  const runningTask: TaskRecord = {
    ...task,
    status: "running",
    updatedAt: now,
  };
  await input.store.upsertTask(runningTask);

  let job: ValidationJobRecord;
  try {
    const start = await input.validator.startValidation({
      missionId: mission.missionId,
      workspaceRoot: input.store.workspaceRoot,
      cwd: input.store.workspaceRoot,
      prompt: taskPrompt(task),
    });
    job = await input.validator.getValidationResult(start.jobId);
  } catch (error) {
    const finishedAt = clock(input.now);
    const failedTask: TaskRecord = {
      ...withTaskErrorDetail(runningTask, error, finishedAt),
      status: "failed",
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(
      input.store,
      mission,
      "failed",
      `Validation task ${task.taskId} failed: ${toErrorMessage(error)}`,
      finishedAt
    );
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null,
    };
  }

  const finishedAt = clock(input.now);

  if (job.status !== "completed" || !job.validationSummary) {
    const failedTask: TaskRecord = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "failed",
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(
      input.store,
      mission,
      "failed",
      `Validation task ${task.taskId} failed: ${job.error ?? "missing validation summary"}`,
      finishedAt
    );
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null,
    };
  }

  if (job.validationSummary.verdict === "pass") {
    const succeededTask: TaskRecord = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "succeeded",
    };
    const providers = normalizeMissionProviderSelection(mission.providers);
    const queued = queuePlannedMilestoneTasks(mission, providers, finishedAt);

    if (queued.createdTasks.length > 0) {
      await persistMissionAndTasks(input.store, queued.mission, [
        succeededTask,
        ...queued.createdTasks,
      ]);
      const latestTasks = await input.store.listTasks(mission.missionId);

      return {
        mission: queued.mission,
        tasks: latestTasks,
        advancedTask: succeededTask,
        createdTasks: queued.createdTasks,
        nextTask: nextExecutableTask(latestTasks),
      };
    }

    await input.store.upsertTask(succeededTask);
    const succeededMission = await completeMission(
      input.store,
      mission,
      "succeeded",
      job.validationSummary.summary,
      finishedAt
    );
    return {
      mission: succeededMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: succeededTask,
      createdTasks: [],
      nextTask: null,
    };
  }

  const completedTask: TaskRecord = {
    ...withTaskJobDetail(runningTask, job, finishedAt),
    status: "succeeded",
  };
  const createdTasks = queueFollowUpAfterValidation(mission.missionId, job.validationSummary, {
    now: finishedAt,
    providers: normalizeMissionProviderSelection(mission.providers),
    taskDetail: parseTaskDetail(task.detail),
  });
  const runningMission: MissionRecord = {
    ...mission,
    status: "running",
    updatedAt: finishedAt,
    result: {
      summary: summarizeValidation(job.validationSummary),
    },
  };
  await persistMissionAndTasks(input.store, runningMission, [completedTask, ...createdTasks]);
  const latestTasks = await input.store.listTasks(mission.missionId);

  return {
    mission: runningMission,
    tasks: latestTasks,
    advancedTask: completedTask,
    createdTasks,
    nextTask: nextExecutableTask(latestTasks),
  };
}

export async function resumeMission(
  input: ResumeMissionInput
): Promise<ResumeMissionResult> {
  const mission = await input.store.readMission(input.missionId);
  if (!mission) {
    throw new Error(`Mission ${input.missionId} not found.`);
  }

  const tasks = await input.store.listTasks(input.missionId);
  const nextTask = nextExecutableTask(tasks);

  if (TERMINAL_MISSION_STATUSES.has(mission.status) || !nextTask) {
    return {
      mission,
      tasks,
      advancedTask: null,
      createdTasks: [],
      nextTask,
    };
  }

  const now = clock(input.now);
  if (nextTask.taskType === "work") {
    return runWorkTask(mission, tasks, nextTask, input, now);
  }
  return runValidateTask(mission, nextTask, input, now);
}

export function missionNeedsValidationSupport(
  task: TaskRecord | null
): boolean {
  return task?.taskType === "validate" && task.status === "pending";
}

export function isTerminalTask(task: TaskRecord): boolean {
  return TERMINAL_TASK_STATUSES.has(task.status);
}
