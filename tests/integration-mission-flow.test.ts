import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ValidationJobRecord } from "../src/adapters/validator.js";
import type { JobRecord } from "../src/types/job.js";
import { createRuntimeStateStore } from "../src/lib/state.js";
import {
  bootstrapMission,
  resumeMission,
} from "../src/orchestrator/runner.js";
import { repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

class FakeWorkerAdapter {
  readonly provider = "kimi" as const;

  constructor(private readonly outputText: string) {}

  async startTask(): Promise<{ jobId: string; status: "completed" }> {
    return {
      jobId: "worker-job-1",
      status: "completed",
    };
  }

  async getTaskResult(): Promise<JobRecord> {
    const now = "2026-04-08T00:00:10.000Z";
    return {
      id: "worker-job-1",
      role: "worker",
      provider: "kimi",
      status: "completed",
      input: {
        prompt: "do work",
        cwd: "/tmp/workspace",
        workspaceRoot: "/tmp/workspace",
      },
      output: {
        rawText: this.outputText,
      },
      workspaceHash: "workspace-hash",
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: now,
    };
  }

  async inspectAvailability(): Promise<{ available: true; message: string }> {
    return {
      available: true,
      message: "fake worker",
    };
  }
}

class FakeValidatorAdapter {
  constructor(private readonly verdict: ValidationJobRecord["validationSummary"]) {}

  async startValidation(): Promise<{ jobId: string; status: "completed" }> {
    return {
      jobId: "validator-job-1",
      status: "completed",
    };
  }

  async getValidationResult(): Promise<ValidationJobRecord> {
    const now = "2026-04-08T00:00:20.000Z";
    return {
      id: "validator-job-1",
      role: "validator",
      provider: "codex",
      status: "completed",
      input: {
        prompt: "validate work",
        cwd: "/tmp/workspace",
        workspaceRoot: "/tmp/workspace",
      },
      validationSummary: this.verdict,
      workspaceHash: "workspace-hash",
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: now,
    };
  }
}

describe("mission flow integration", () => {
  it("bootstraps mission and advances work then validate, creating repair task on failed validation", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-state-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const worker = new FakeWorkerAdapter("worker output");
    const validator = new FakeValidatorAdapter({
      verdict: "fail",
      summary: "Need fixes",
      findings: [
        {
          severity: "medium",
          title: "Missing repair",
          detail: "Add a follow-up work task",
        },
      ],
    });

    const bootstrapped = await bootstrapMission({
      prompt: "Ship task-first mission orchestration",
      store,
    });

    expect(bootstrapped.tasks.map((task) => task.taskType)).toEqual(["work", "validate"]);

    const firstStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const tasksAfterWork = await store.listTasks(bootstrapped.mission.missionId);
    const workTask = tasksAfterWork.find((task) => task.taskType === "work");
    const validateTask = tasksAfterWork.find(
      (task) => task.taskType === "validate" && task.status !== "succeeded"
    );

    expect(firstStep.advancedTask?.taskType).toBe("work");
    expect(workTask?.status).toBe("succeeded");
    expect(validateTask?.status).toBe("pending");

    const secondStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const tasksAfterValidate = await store.listTasks(bootstrapped.mission.missionId);
    const repairTask = tasksAfterValidate.find(
      (task) => task.taskType === "work" && task.status === "pending" && task !== workTask
    );
    const mission = await store.readMission(bootstrapped.mission.missionId);
    const validateTaskAfterRun = tasksAfterValidate.find(
      (task) => task.taskType === "validate" && task.taskId === secondStep.advancedTask?.taskId
    );

    expect(secondStep.advancedTask?.taskType).toBe("validate");
    expect(secondStep.advancedTask?.status).toBe("succeeded");
    expect(validateTaskAfterRun?.status).toBe("succeeded");
    expect(repairTask).toBeDefined();
    expect(repairTask?.title?.includes("repair")).toBe(true);
    expect(mission?.status).toBe("running");
  });

  it("runs the real main.ts resume path for a pending validate task instead of leaving it pending", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-resume-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot });
    const worker = new FakeWorkerAdapter("worker output");
    const validator = new FakeValidatorAdapter({
      verdict: "warning",
      summary: "Need follow-up work",
      findings: [
        {
          severity: "low",
          title: "Polish required",
          detail: "Add a repair task",
        },
      ],
    });
    const bootstrapped = await bootstrapMission({
      prompt: "Exercise main resume validate path",
      store,
    });

    await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });

    const beforeMainResume = await store.listTasks(bootstrapped.mission.missionId);
    const pendingValidateTask = beforeMainResume.find(
      (task) => task.taskType === "validate" && task.status === "pending"
    );

    expect(pendingValidateTask).toBeDefined();

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "resume", bootstrapped.mission.missionId],
      {
        cwd: workspaceRoot,
      }
    );

    const afterMainResume = await store.listTasks(bootstrapped.mission.missionId);
    const validateTask = afterMainResume.find(
      (task) => task.taskType === "validate" && task.taskId === pendingValidateTask?.taskId
    );

    expect(command.stdout.includes("waiting on validate task")).toBe(false);
    expect(command.stdout.includes("Advanced task:")).toBe(true);
    expect(validateTask?.status).not.toBe("pending");
    expect(validateTask?.status).toBe("failed");
  });
});
