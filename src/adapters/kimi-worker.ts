import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashWorkspaceRoot, resolveWorkspaceRoot } from "../lib/workspace.js";
import type { JobRecord } from "../types/job.js";
import type {
  StartWorkerTaskInput,
  WorkerAdapter,
  WorkerAvailability,
} from "./worker.js";

const DEFAULT_RUNTIME_SUBDIR = path.join(".claude-plugin", "runtime");
const JOBS_SUBDIR = path.join("worker-jobs", "kimi");

type KimiCliWorkerAdapterOptions = {
  workspaceRoot?: string;
  stateRootDir?: string;
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
};

type ExecutionOutcome = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

type RuntimePaths = {
  workspaceRoot: string;
  workspaceHash: string;
  stateRootDir: string;
  jobsDir: string;
};

function sanitizeKimiOutput(raw: string | null | undefined): string {
  const lines = String(raw ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");

  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") {
    lines.pop();
  }

  const resumeLineIndex = lines.findIndex((line) =>
    line.startsWith("To resume this session:")
  );
  const cleaned = resumeLineIndex >= 0 ? lines.slice(0, resumeLineIndex) : lines;

  while (cleaned.length > 0 && cleaned[cleaned.length - 1]?.trim() === "") {
    cleaned.pop();
  }

  return cleaned.join("\n");
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function generateJobId(): string {
  return `kimi-job-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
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

async function collectOutput(
  child: ReturnType<typeof spawn>
): Promise<ExecutionOutcome> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ code, signal, stdout, stderr });
    });
  });
}

export class KimiCliWorkerAdapter implements WorkerAdapter {
  readonly provider = "kimi" as const;
  private readonly options: KimiCliWorkerAdapterOptions;

  constructor(options: KimiCliWorkerAdapterOptions = {}) {
    this.options = options;
  }

  async startTask(input: StartWorkerTaskInput): Promise<JobRecord> {
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("prompt is required");
    }

    const runtime = await this.resolveRuntimePaths();
    const now = new Date().toISOString();
    const jobId = generateJobId();
    const baseRecord: JobRecord = {
      jobId,
      provider: this.provider,
      status: "running",
      prompt,
      workspaceRoot: runtime.workspaceRoot,
      workspaceHash: runtime.workspaceHash,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
    };

    await this.writeJobRecord(runtime, baseRecord);

    try {
      const outcome = await this.runKimiPrompt(prompt, input.cwd ?? runtime.workspaceRoot);
      const finishedAt = new Date().toISOString();
      const normalizedOutput = sanitizeKimiOutput(outcome.stdout);
      const nextRecord: JobRecord = {
        ...baseRecord,
        status: outcome.code === 0 ? "completed" : "failed",
        output: normalizedOutput,
        error:
          outcome.code === 0
            ? undefined
            : outcome.stderr.trim() || `kimi exited with code ${outcome.code}`,
        exitCode: outcome.code,
        updatedAt: finishedAt,
        finishedAt,
      };
      await this.writeJobRecord(runtime, nextRecord);
      return nextRecord;
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const failedRecord: JobRecord = {
        ...baseRecord,
        status: "failed",
        error: toErrorMessage(error),
        updatedAt: finishedAt,
        finishedAt,
      };
      await this.writeJobRecord(runtime, failedRecord);
      return failedRecord;
    }
  }

  async getTaskResult(jobId: string): Promise<JobRecord | null> {
    const runtime = await this.resolveRuntimePaths();
    return readJsonRecord<JobRecord>(this.jobFile(runtime, jobId));
  }

  async inspectAvailability(): Promise<WorkerAvailability> {
    try {
      const runtime = await this.resolveRuntimePaths();
      const child = spawn(this.binaryPath(), ["--version"], {
        cwd: runtime.workspaceRoot,
        env: this.execEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const outcome = await collectOutput(child);
      if (outcome.code === 0) {
        return {
          available: true,
          message: outcome.stdout.trim() || "kimi cli available",
        };
      }
      return {
        available: false,
        message: outcome.stderr.trim() || `kimi exited with code ${outcome.code}`,
      };
    } catch (error) {
      return {
        available: false,
        message: toErrorMessage(error),
      };
    }
  }

  private binaryPath(): string {
    return this.options.binaryPath || process.env.KIMI_BINARY || "kimi";
  }

  private execEnv(): NodeJS.ProcessEnv {
    return this.options.env ?? process.env;
  }

  private async resolveRuntimePaths(): Promise<RuntimePaths> {
    const workspaceRoot = this.options.workspaceRoot
      ? path.resolve(this.options.workspaceRoot)
      : await resolveWorkspaceRoot(process.cwd());
    const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
    const stateRootDir = this.options.stateRootDir
      ? path.resolve(this.options.stateRootDir)
      : path.join(workspaceRoot, DEFAULT_RUNTIME_SUBDIR);
    return {
      workspaceRoot,
      workspaceHash,
      stateRootDir,
      jobsDir: path.join(stateRootDir, workspaceHash, JOBS_SUBDIR),
    };
  }

  private jobFile(runtime: RuntimePaths, jobId: string): string {
    return path.join(runtime.jobsDir, `${encodeURIComponent(jobId)}.json`);
  }

  private async writeJobRecord(runtime: RuntimePaths, record: JobRecord): Promise<void> {
    await writeJsonRecord(this.jobFile(runtime, record.jobId), record);
  }

  private async runKimiPrompt(prompt: string, cwd: string): Promise<ExecutionOutcome> {
    const child = spawn(this.binaryPath(), ["--quiet", "--prompt", prompt], {
      cwd,
      env: this.execEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    return collectOutput(child);
  }
}

