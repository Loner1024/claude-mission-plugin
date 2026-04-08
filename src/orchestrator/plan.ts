import { randomUUID } from "node:crypto";
import type { ValidationSummary } from "../adapters/validator.js";
import type { TaskRecord } from "../types/mission.js";
import {
  DEFAULT_MISSION_PROVIDER_SELECTION,
  type MissionProviderSelection,
} from "../types/providers.js";

type TaskPlanOptions = {
  now?: string;
  providers?: MissionProviderSelection;
};

export type TaskDetailPayload = {
  prompt: string;
  summary?: string;
  sourceTaskId?: string;
  validationSummary?: ValidationSummary;
  workerOutput?: string;
  notes?: string;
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

function createWorkPrompt(prompt: string): string {
  return [
    "Execute the mission goal in the current workspace.",
    `Mission goal: ${prompt.trim()}`,
  ].join("\n");
}

function createValidationPrompt(prompt: string): string {
  return [
    "Run validator review for the latest completed work in the current workspace.",
    `Mission goal: ${prompt.trim()}`,
    "Return a validationSummary with verdict, summary, and findings.",
  ].join("\n");
}

function createRepairPrompt(summary: ValidationSummary): string {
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
    "Repair the issues found during validation.",
    `Validation verdict: ${summary.verdict}`,
    `Validation summary: ${summary.summary}`,
    "Findings:",
    findings,
  ].join("\n");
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
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) {
    throw new Error("prompt is required");
  }

  const now = options.now ?? new Date().toISOString();
  const validateAt = shiftIsoTimestamp(now, 1);
  const workTaskId = createTaskId("work");
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;

  return [
    {
      missionId,
      taskId: workTaskId,
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title: "Initial work",
      detail: serializeTaskDetail({
        prompt: createWorkPrompt(normalizedPrompt),
      }),
      createdAt: now,
      updatedAt: now,
    },
    {
      missionId,
      taskId: createTaskId("validate"),
      taskType: "validate",
      role: providers.validator,
      status: "pending",
      title: "Validate latest work",
      detail: serializeTaskDetail({
        prompt: createValidationPrompt(normalizedPrompt),
        sourceTaskId: workTaskId,
        notes: "validator waits for the latest completed work task",
      }),
      createdAt: validateAt,
      updatedAt: validateAt,
    },
  ];
}

export function queueFollowUpAfterValidation(
  missionId: string,
  summary: ValidationSummary,
  options: TaskPlanOptions = {}
): TaskRecord[] {
  const now = options.now ?? new Date().toISOString();
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;

  return [
    {
      missionId,
      taskId: createTaskId("repair"),
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title: "repair validation findings",
      detail: serializeTaskDetail({
        prompt: createRepairPrompt(summary),
        summary: summary.summary,
        validationSummary: summary,
      }),
      createdAt: now,
      updatedAt: now,
    },
  ];
}
