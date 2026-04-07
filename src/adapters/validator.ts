import type { JobRecord, JobStatus } from "../types/job.js";

export interface ValidationFinding {
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  detail: string;
  file?: string;
  line?: number;
}

export interface ValidationSummary {
  verdict: "pass" | "fail" | "warning";
  summary: string;
  findings: ValidationFinding[];
}

export interface StartValidationInput {
  missionId: string;
  workspaceRoot: string;
  cwd: string;
  prompt: string;
}

export interface ValidationTaskStartResult {
  jobId: string;
  status: JobStatus;
}

export type ValidationJobRecord = JobRecord & {
  validationSummary?: ValidationSummary;
};

export interface ValidatorAdapter {
  startValidation(input: StartValidationInput): Promise<ValidationTaskStartResult>;
  getValidationResult(jobId: string): Promise<ValidationJobRecord>;
}
