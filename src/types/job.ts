export type WorkerProvider = "kimi";

export type JobStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "canceled";

export interface JobRecord {
  jobId: string;
  provider: WorkerProvider;
  status: JobStatus;
  prompt: string;
  output?: string;
  error?: string;
  exitCode?: number | null;
  workspaceRoot: string;
  workspaceHash: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}
