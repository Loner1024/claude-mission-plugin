import type { MissionProviderSelection } from "./providers.js";

export type RuntimeRole = "claude" | "kimi" | "codex";

export type MissionStatus =
  | "pending"
  | "running"
  | "paused"
  | "succeeded"
  | "failed"
  | "canceled";

export type TaskType = "work" | "validate";

export type TaskStatus =
  | "pending"
  | "running"
  | "blocked"
  | "succeeded"
  | "failed"
  | "canceled";

export interface MissionResult {
  summary: string;
  output?: string;
  finishedAt?: string;
}

export interface MissionMilestone {
  index: number;
  title: string;
}

export interface MissionPlan {
  goal: string;
  milestones: MissionMilestone[];
  nextMilestoneIndex: number;
}

export interface MissionRecord {
  missionId: string;
  workspaceHash: string;
  workspaceRoot: string;
  providers?: MissionProviderSelection;
  plan?: MissionPlan;
  status: MissionStatus;
  createdAt: string;
  updatedAt: string;
  result?: MissionResult;
}

export interface TaskRecord {
  missionId: string;
  taskId: string;
  taskType: TaskType;
  role: RuntimeRole;
  status: TaskStatus;
  title: string;
  detail?: string;
  createdAt: string;
  updatedAt: string;
}
