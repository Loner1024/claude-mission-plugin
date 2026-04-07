import type { JobRecord, WorkerProvider } from "../types/job.js";

export interface StartWorkerTaskInput {
  prompt: string;
  cwd?: string;
}

export interface WorkerAvailability {
  available: boolean;
  message: string;
}

export interface WorkerAdapter {
  readonly provider: WorkerProvider;
  startTask(input: StartWorkerTaskInput): Promise<JobRecord>;
  getTaskResult(jobId: string): Promise<JobRecord | null>;
  inspectAvailability(): Promise<WorkerAvailability>;
}
