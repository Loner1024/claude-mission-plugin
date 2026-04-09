import { randomUUID } from "node:crypto";
import type { ValidationSummary } from "../adapters/validator.js";
import type { MissionPlan, TaskRecord } from "../types/mission.js";
import {
  DEFAULT_MISSION_PROVIDER_SELECTION,
  type MissionProviderSelection,
} from "../types/providers.js";

type TaskPlanOptions = {
  now?: string;
  providers?: MissionProviderSelection;
  taskDetail?: TaskDetailPayload | null;
};

export type TaskDetailPayload = {
  prompt: string;
  summary?: string;
  sourceTaskId?: string;
  validationSummary?: ValidationSummary;
  workerOutput?: string;
  notes?: string;
  missionGoal?: string;
  milestoneIndex?: number;
  milestoneCount?: number;
  milestoneTitle?: string;
  repairIteration?: number;
};

function createTaskId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

function serializeTaskDetail(detail: TaskDetailPayload): string {
  return JSON.stringify(detail, null, 2);
}

function shiftIsoTimestamp(timestamp: string, offsetMs: number): string {
  return new Date(new Date(timestamp).getTime() + offsetMs).toISOString();
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sanitizeMilestoneTitle(value: string): string {
  return normalizeWhitespace(value).replace(/[。；;]+$/u, "").trim();
}

function extractMissionGoal(prompt: string): string {
  const firstMilestoneIndex = prompt.search(/\b1[.)、]\s+/u);
  if (firstMilestoneIndex < 0) {
    return prompt;
  }

  const prefix = prompt
    .slice(0, firstMilestoneIndex)
    .replace(/(?:任务列表|task list|tasks|milestones|steps)\s*[:：]\s*$/iu, "")
    .trim();

  return prefix || prompt;
}

function extractNumberedMilestones(prompt: string): string[] {
  const matches = [
    ...prompt.matchAll(/\b\d+[.)、]\s+([\s\S]*?)(?=(?:\s+\d+[.)、]\s+)|$)/gu),
  ];

  return matches
    .map((match) => sanitizeMilestoneTitle(match[1] ?? ""))
    .filter((title) => title.length > 0);
}

function extractBulletedMilestones(prompt: string): string[] {
  return prompt
    .split(/\r?\n/u)
    .map((line) => line.match(/^\s*(?:[-*•]|\d+[.)、])\s+(.+)$/u)?.[1] ?? "")
    .map((title) => sanitizeMilestoneTitle(title))
    .filter((title) => title.length > 0);
}

function milestoneProgressLabel(milestoneIndex: number, milestoneCount: number): string {
  return `Milestone ${milestoneIndex}/${milestoneCount}`;
}

function milestoneTaskTitle(
  prefix: string,
  milestoneIndex: number,
  milestoneCount: number,
  milestoneTitle: string
): string {
  if (!prefix) {
    return `${milestoneProgressLabel(milestoneIndex, milestoneCount)}: ${milestoneTitle}`;
  }

  return `${prefix} milestone ${milestoneIndex}/${milestoneCount}: ${milestoneTitle}`;
}

function createWorkPrompt(
  missionGoal: string,
  milestoneIndex: number,
  milestoneCount: number,
  milestoneTitle: string
): string {
  return [
    "Mission worker task (work): implement only the current milestone in this workspace.",
    "",
    "Execution model:",
    "- Follow mission-orchestrator flow: work -> validate -> repair (if needed).",
    "- Do not jump to later milestones.",
    "- Keep changes scoped to this milestone.",
    "",
    "Scope:",
    `Mission goal: ${missionGoal.trim()}`,
    `Current milestone: ${milestoneTitle}`,
    `Milestone progress: ${milestoneIndex}/${milestoneCount}`,
    "",
    "Quality requirements:",
    "- Apply TDD for code changes (red -> green -> refactor).",
    "- Run targeted verification commands before handoff.",
    "- Record concrete evidence (commands, exit codes, and observations).",
    "- Report discovered issues and any unfinished non-blocking items explicitly.",
  ].join("\n");
}

function createValidationPrompt(
  missionGoal: string,
  milestoneIndex: number,
  milestoneCount: number,
  milestoneTitle: string
): string {
  return [
    "Mission validator task (validate): review the latest completed work for the current milestone.",
    "",
    "Validation scope:",
    `Mission goal: ${missionGoal.trim()}`,
    `Current milestone: ${milestoneTitle}`,
    `Milestone progress: ${milestoneIndex}/${milestoneCount}`,
    "",
    "Output contract:",
    "- Return validationSummary with verdict, summary, and findings.",
    "- Use verdict pass only when no actionable issues remain.",
    "- Use verdict warning for non-blocking follow-ups.",
    "- Use verdict fail for blocking defects that require repair.",
    "- Include file and line when possible for each finding.",
  ].join("\n");
}

function createRepairPrompt(
  summary: ValidationSummary,
  taskDetail?: TaskDetailPayload | null
): string {
  const findings = summary.findings.length
    ? summary.findings
        .map((finding, index) => {
          const location =
            finding.file && finding.line
              ? ` (${finding.file}:${finding.line})`
              : finding.file
              ? ` (${finding.file})`
              : "";
          return `${index + 1}. [${finding.severity}] ${finding.title}${location}: ${finding.detail}`;
        })
        .join("\n")
    : "No findings were provided.";

  return [
    "Mission worker repair task: address validator findings for the current milestone.",
    "Follow mission-orchestrator flow and prepare output for validator rerun.",
    taskDetail?.missionGoal ? `Mission goal: ${taskDetail.missionGoal}` : "",
    taskDetail?.milestoneTitle ? `Current milestone: ${taskDetail.milestoneTitle}` : "",
    taskDetail?.milestoneIndex && taskDetail.milestoneCount
      ? `Milestone progress: ${taskDetail.milestoneIndex}/${taskDetail.milestoneCount}`
      : "",
    `Validation verdict: ${summary.verdict}`,
    `Validation summary: ${summary.summary}`,
    "Findings:",
    findings,
  ]
    .filter(Boolean)
    .join("\n");
}

function serializeMilestoneDetail(
  prompt: string,
  missionGoal: string,
  milestoneIndex: number,
  milestoneCount: number,
  milestoneTitle: string,
  extra: Omit<
    TaskDetailPayload,
    "prompt" | "missionGoal" | "milestoneIndex" | "milestoneCount" | "milestoneTitle"
  > = {}
): string {
  return serializeTaskDetail({
    prompt,
    missionGoal,
    milestoneIndex,
    milestoneCount,
    milestoneTitle,
    ...extra,
  });
}

export function buildMissionPlan(prompt: string): MissionPlan {
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) {
    throw new Error("prompt is required");
  }

  const numberedMilestones = extractNumberedMilestones(normalizedPrompt);
  const bulletedMilestones =
    numberedMilestones.length > 1 ? [] : extractBulletedMilestones(normalizedPrompt);
  const milestoneTitles =
    numberedMilestones.length > 1
      ? numberedMilestones
      : bulletedMilestones.length > 1
      ? bulletedMilestones
      : [normalizeWhitespace(normalizedPrompt)];

  return {
    goal: extractMissionGoal(normalizedPrompt),
    milestones: milestoneTitles.map((title, index) => ({
      index: index + 1,
      title,
    })),
    nextMilestoneIndex: Math.min(1, milestoneTitles.length),
  };
}

export function buildMilestoneTasks(
  missionId: string,
  plan: MissionPlan,
  milestonePosition: number,
  options: TaskPlanOptions = {}
): TaskRecord[] {
  const milestone = plan.milestones[milestonePosition];
  if (!milestone) {
    throw new Error(`milestone ${milestonePosition + 1} is not available`);
  }

  const now = options.now ?? new Date().toISOString();
  const validateAt = shiftIsoTimestamp(now, 1);
  const workTaskId = createTaskId("work");
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;
  const milestoneCount = plan.milestones.length;

  return [
    {
      missionId,
      taskId: workTaskId,
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title: milestoneTaskTitle("", milestone.index, milestoneCount, milestone.title),
      detail: serializeMilestoneDetail(
        createWorkPrompt(plan.goal, milestone.index, milestoneCount, milestone.title),
        plan.goal,
        milestone.index,
        milestoneCount,
        milestone.title
      ),
      createdAt: now,
      updatedAt: now,
    },
    {
      missionId,
      taskId: createTaskId("validate"),
      taskType: "validate",
      role: providers.validator,
      status: "pending",
      title: milestoneTaskTitle("Validate", milestone.index, milestoneCount, milestone.title),
      detail: serializeMilestoneDetail(
        createValidationPrompt(plan.goal, milestone.index, milestoneCount, milestone.title),
        plan.goal,
        milestone.index,
        milestoneCount,
        milestone.title,
        {
          sourceTaskId: workTaskId,
          notes: "validator waits for the latest completed work task",
        }
      ),
      createdAt: validateAt,
      updatedAt: validateAt,
    },
  ];
}

export function parseTaskDetail(detail?: string): TaskDetailPayload | null {
  if (!detail) {
    return null;
  }

  try {
    const parsed = JSON.parse(detail) as Partial<TaskDetailPayload>;
    if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
      return null;
    }
    return {
      ...parsed,
      prompt: parsed.prompt.trim(),
    };
  } catch {
    return {
      prompt: detail,
    };
  }
}

export function buildInitialTasks(
  missionId: string,
  prompt: string,
  options: TaskPlanOptions = {}
): TaskRecord[] {
  return buildMilestoneTasks(missionId, buildMissionPlan(prompt), 0, options);
}

export function queueFollowUpAfterValidation(
  missionId: string,
  summary: ValidationSummary,
  options: TaskPlanOptions = {}
): TaskRecord[] {
  const now = options.now ?? new Date().toISOString();
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;
  const taskDetail = options.taskDetail;
  const repairIteration = (taskDetail?.repairIteration ?? 0) + 1;
  const title =
    taskDetail?.milestoneIndex && taskDetail.milestoneCount && taskDetail.milestoneTitle
      ? `repair milestone ${taskDetail.milestoneIndex}/${taskDetail.milestoneCount}: ${taskDetail.milestoneTitle}`
      : "repair validation findings";

  return [
    {
      missionId,
      taskId: createTaskId("repair"),
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title,
      detail: serializeTaskDetail({
        prompt: createRepairPrompt(summary, taskDetail),
        summary: summary.summary,
        validationSummary: summary,
        missionGoal: taskDetail?.missionGoal,
        milestoneIndex: taskDetail?.milestoneIndex,
        milestoneCount: taskDetail?.milestoneCount,
        milestoneTitle: taskDetail?.milestoneTitle,
        repairIteration,
      }),
      createdAt: now,
      updatedAt: now,
    },
  ];
}
