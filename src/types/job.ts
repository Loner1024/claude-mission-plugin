export type WorkerProvider = "kimi" | "codex";

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export type JobRole = "worker" | "validator";

export interface JobInput {
  prompt: string;
  cwd: string;
  workspaceRoot: string;
}

export interface JobOutput {
  rawText?: string;
}

export interface JobRecord {
  id: string;
  role: JobRole;
  provider: WorkerProvider;
  status: JobStatus;
  input: JobInput;
  output?: JobOutput;
  error?: string;
  missionId?: string;
  exitCode?: number | null;
  workspaceHash: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}
