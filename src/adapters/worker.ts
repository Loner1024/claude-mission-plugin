import type { JobRecord, JobStatus, WorkerProvider } from "../types/job.js";

export interface StartWorkerTaskInput {
  missionId: string;
  workspaceRoot: string;
  cwd: string;
  prompt: string;
}

export interface WorkerAvailability {
  available: boolean;
  message: string;
}

export interface WorkerTaskStartResult {
  jobId: string;
  status: JobStatus;
}

export interface WorkerAdapter {
  readonly provider: WorkerProvider;
  startTask(input: StartWorkerTaskInput): Promise<WorkerTaskStartResult>;
  getTaskResult(jobId: string): Promise<JobRecord>;
  inspectAvailability(): Promise<WorkerAvailability>;
}
