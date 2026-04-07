import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashWorkspaceRoot, resolveWorkspaceRoot } from "../lib/workspace.js";
import type { JobStatus } from "../types/job.js";
import type {
  StartValidationInput,
  ValidationFinding,
  ValidationJobRecord,
  ValidationSummary,
  ValidationTaskStartResult,
  ValidatorAdapter,
} from "./validator.js";

const DEFAULT_RUNTIME_SUBDIR = path.join(".claude-plugin", "runtime");
const JOBS_SUBDIR = path.join("validator-jobs", "codex");
const JOB_HANDLE_PREFIX = "codex-validator-job";

type RuntimePaths = {
  workspaceRoot: string;
  workspaceHash: string;
  jobsDir: string;
};

type RunSession = (input: StartValidationInput) => Promise<unknown>;

type CodexAppServerValidatorAdapterOptions = {
  workspaceRoot?: string;
  stateRootDir?: string;
  runSession?: RunSession;
};

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function generateJobId(workspaceHash: string): string {
  return `${JOB_HANDLE_PREFIX}:${workspaceHash}:${Date.now().toString(36)}-${randomUUID().slice(
    0,
    8
  )}`;
}

function parseJobHandle(
  jobId: string
): { workspaceHash: string; nonce: string } | null {
  const parts = jobId.split(":");
  if (parts.length !== 3 || parts[0] !== JOB_HANDLE_PREFIX) {
    return null;
  }
  const [_, workspaceHash, nonce] = parts;
  if (!workspaceHash || !nonce) {
    return null;
  }
  return { workspaceHash, nonce };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeLine(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return undefined;
  }
  const line = Math.floor(raw);
  return line > 0 ? line : undefined;
}

function normalizeFinding(raw: unknown, index: number): ValidationFinding {
  const candidate = isObjectRecord(raw) ? raw : {};
  const severityRaw =
    typeof candidate.severity === "string" ? candidate.severity.trim().toLowerCase() : "";
  const severity: ValidationFinding["severity"] =
    severityRaw === "critical"
      ? "critical"
      : severityRaw === "high" || severityRaw === "error"
      ? "high"
      : severityRaw === "medium" ||
        severityRaw === "warning" ||
        severityRaw === "warn"
      ? "medium"
      : severityRaw === "low"
      ? "low"
      : "low";
  const title =
    typeof candidate.title === "string" && candidate.title.trim()
      ? candidate.title.trim()
      : `Finding ${index + 1}`;
  const detail =
    typeof candidate.detail === "string" && candidate.detail.trim()
      ? candidate.detail.trim()
      : "No detail provided.";

  const normalized: ValidationFinding = {
    severity,
    title,
    detail,
  };
  if (typeof candidate.file === "string" && candidate.file.trim()) {
    normalized.file = candidate.file.trim();
  }
  const line = normalizeLine(candidate.line);
  if (typeof line === "number") {
    normalized.line = line;
  }
  return normalized;
}

function parseVerdict(raw: unknown): ValidationSummary["verdict"] {
  if (raw === "pass" || raw === "fail" || raw === "warning") {
    return raw;
  }
  throw new Error("invalid validation verdict");
}

export function normalizeValidationSummary(raw: unknown): ValidationSummary {
  if (!isObjectRecord(raw)) {
    throw new Error("invalid validation payload");
  }
  const candidate = isObjectRecord(raw.validationSummary) ? raw.validationSummary : raw;
  const verdict = parseVerdict(candidate.verdict);
  if (typeof candidate.summary !== "string" || !candidate.summary.trim()) {
    throw new Error("invalid validation summary");
  }
  if (!Array.isArray(candidate.findings)) {
    throw new Error("invalid validation findings");
  }
  const findings = candidate.findings.map((finding, index) =>
    normalizeFinding(finding, index)
  );

  return {
    verdict,
    summary: candidate.summary.trim(),
    findings,
  };
}

async function readJsonRecord<T>(filePath: string): Promise<T | null> {
  try {
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function writeJsonRecord<T>(filePath: string, payload: T): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
}

export class CodexAppServerValidatorAdapter implements ValidatorAdapter {
  readonly provider = "codex" as const;
  private readonly options: CodexAppServerValidatorAdapterOptions;

  constructor(options: CodexAppServerValidatorAdapterOptions = {}) {
    this.options = options;
  }

  async startValidation(input: StartValidationInput): Promise<ValidationTaskStartResult> {
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("prompt is required");
    }

    const runtime = await this.resolveRuntimePaths(input.workspaceRoot);
    const now = new Date().toISOString();
    const id = generateJobId(runtime.workspaceHash);

    const queuedRecord: ValidationJobRecord = {
      id,
      role: "validator",
      provider: this.provider,
      status: "queued",
      input: {
        prompt,
        cwd: input.cwd,
        workspaceRoot: input.workspaceRoot,
      },
      missionId: input.missionId,
      workspaceHash: runtime.workspaceHash,
      createdAt: now,
      updatedAt: now,
    };
    await this.writeJobRecord(runtime, queuedRecord);

    const runningAt = new Date().toISOString();
    const runningRecord: ValidationJobRecord = {
      ...queuedRecord,
      status: "running",
      updatedAt: runningAt,
      startedAt: runningAt,
    };
    await this.writeJobRecord(runtime, runningRecord);

    let finalStatus: JobStatus = "failed";
    try {
      const raw = await this.runSession()({
        ...input,
        prompt,
      });
      const validationSummary = normalizeValidationSummary(raw);
      const finishedAt = new Date().toISOString();
      const completedRecord: ValidationJobRecord = {
        ...runningRecord,
        status: "completed",
        validationSummary,
        updatedAt: finishedAt,
        finishedAt,
      };
      await this.writeJobRecord(runtime, completedRecord);
      finalStatus = completedRecord.status;
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const failedRecord: ValidationJobRecord = {
        ...runningRecord,
        status: "failed",
        error: toErrorMessage(error),
        updatedAt: finishedAt,
        finishedAt,
      };
      await this.writeJobRecord(runtime, failedRecord);
      finalStatus = failedRecord.status;
    }

    return {
      jobId: id,
      status: finalStatus,
    };
  }

  async getValidationResult(jobId: string): Promise<ValidationJobRecord> {
    const locator = parseJobHandle(jobId);
    const record = locator
      ? await readJsonRecord<ValidationJobRecord>(
          this.jobFileByWorkspaceHash(await this.resolveStateRootDir(), locator.workspaceHash, jobId)
        )
      : await readJsonRecord<ValidationJobRecord>(
          this.jobFile(await this.resolveRuntimePaths(), jobId)
        );
    if (!record) {
      throw new Error(`job ${jobId} not found`);
    }
    return record;
  }

  private runSession(): RunSession {
    return (
      this.options.runSession ??
      (async () => {
        throw new Error("Codex validator runner is not configured");
      })
    );
  }

  private async resolveStateRootDir(workspaceRootHint?: string): Promise<string> {
    if (this.options.stateRootDir) {
      return path.resolve(this.options.stateRootDir);
    }
    const workspaceRoot = workspaceRootHint
      ? path.resolve(workspaceRootHint)
      : this.options.workspaceRoot
      ? path.resolve(this.options.workspaceRoot)
      : await resolveWorkspaceRoot(process.cwd());
    return path.join(workspaceRoot, DEFAULT_RUNTIME_SUBDIR);
  }

  private async resolveRuntimePaths(workspaceRootHint?: string): Promise<RuntimePaths> {
    const workspaceRoot = workspaceRootHint
      ? path.resolve(workspaceRootHint)
      : this.options.workspaceRoot
      ? path.resolve(this.options.workspaceRoot)
      : await resolveWorkspaceRoot(process.cwd());
    const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
    const stateRootDir = await this.resolveStateRootDir(workspaceRoot);

    return {
      workspaceRoot,
      workspaceHash,
      jobsDir: path.join(stateRootDir, workspaceHash, JOBS_SUBDIR),
    };
  }

  private jobFile(runtime: RuntimePaths, jobId: string): string {
    return path.join(runtime.jobsDir, `${encodeURIComponent(jobId)}.json`);
  }

  private jobFileByWorkspaceHash(
    stateRootDir: string,
    workspaceHash: string,
    jobId: string
  ): string {
    return path.join(
      stateRootDir,
      workspaceHash,
      JOBS_SUBDIR,
      `${encodeURIComponent(jobId)}.json`
    );
  }

  private async writeJobRecord(runtime: RuntimePaths, record: ValidationJobRecord): Promise<void> {
    await writeJsonRecord(this.jobFile(runtime, record.id), record);
  }
}
