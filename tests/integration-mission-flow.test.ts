import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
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
import { createFakeCodexBinary, createFakeKimiBinary, repoPath } from "./test-helpers.js";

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

class ThrowingValidatorAdapter {
  async startValidation(): Promise<{ jobId: string; status: "completed" }> {
    throw new Error("validator startup failed");
  }

  async getValidationResult(): Promise<ValidationJobRecord> {
    throw new Error("unreachable");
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

  it("keeps validate task pending and mission intact when no default codex runner is available", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-resume-ws-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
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
        env: {
          ...process.env,
          CODEX_BINARY: path.join(workspaceRoot, "missing-codex"),
          MISSION_CODEX_VALIDATOR_RUNNER: "",
        },
      }
    );

    const afterMainResume = await store.listTasks(bootstrapped.mission.missionId);
    const validateTask = afterMainResume.find(
      (task) => task.taskType === "validate" && task.taskId === pendingValidateTask?.taskId
    );
    const mission = await store.readMission(bootstrapped.mission.missionId);

    expect(command.stdout.includes("Codex validator is unavailable")).toBe(true);
    expect(command.stdout.includes("Advanced task:")).toBe(false);
    expect(validateTask?.status).toBe("pending");
    expect(mission?.status).toBe("running");
  });

  it("runs the real main.ts resume path successfully when the default codex runner is available", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-success-ws-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeCodexBinary = await createFakeCodexBinary(workspaceRoot);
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
      prompt: "Exercise main resume success path",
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
        env: {
          ...process.env,
          CODEX_BINARY: fakeCodexBinary,
          MISSION_CODEX_VALIDATOR_RUNNER: "",
        },
      }
    );

    const afterMainResume = await store.listTasks(bootstrapped.mission.missionId);
    const validateTask = afterMainResume.find(
      (task) => task.taskType === "validate" && task.taskId === pendingValidateTask?.taskId
    );
    const mission = await store.readMission(bootstrapped.mission.missionId);

    expect(command.stdout.includes("Advanced task:")).toBe(true);
    expect(validateTask?.status).toBe("succeeded");
    expect(mission?.status).toBe("succeeded");
  });

  it("resumes the latest active mission when mission id is omitted", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-resume-default-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeCodexBinary = await createFakeCodexBinary(workspaceRoot);
    const store = await createRuntimeStateStore({ workspaceRoot });
    const worker = new FakeWorkerAdapter("worker output");
    const validator = new FakeValidatorAdapter({
      verdict: "pass",
      summary: "Looks good",
      findings: [],
    });

    const firstMission = await bootstrapMission({
      prompt: "First mission",
      store,
    });
    await resumeMission({
      missionId: firstMission.mission.missionId,
      store,
      worker,
      validator,
    });

    const secondMission = await bootstrapMission({
      prompt: "Second mission",
      store,
    });
    await resumeMission({
      missionId: secondMission.mission.missionId,
      store,
      worker,
      validator,
    });

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "resume"],
      {
        cwd: workspaceRoot,
        env: {
          ...process.env,
          CODEX_BINARY: fakeCodexBinary,
          MISSION_CODEX_VALIDATOR_RUNNER: "",
        },
      }
    );

    const firstTasks = await store.listTasks(firstMission.mission.missionId);
    const secondTasks = await store.listTasks(secondMission.mission.missionId);
    const firstPendingValidate = firstTasks.find(
      (task) => task.taskType === "validate" && task.status === "pending"
    );
    const secondSucceededValidate = secondTasks.find(
      (task) => task.taskType === "validate" && task.status === "succeeded"
    );

    expect(command.stdout.includes(`Mission: ${secondMission.mission.missionId}`)).toBe(true);
    expect(firstPendingValidate).toBeDefined();
    expect(secondSucceededValidate).toBeDefined();
  });

  it("prints runtime usage for --help", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-help-ws-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "--help"],
      { cwd: workspaceRoot }
    );

    expect(command.stdout.includes("Mission runtime companion")).toBe(true);
    expect(command.stdout.includes("Subcommands:")).toBe(true);
    expect(command.stdout.includes("resume [mission-id]")).toBe(true);
  });

  it("binds mission provider defaults on the real main.ts start path", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-start-providers-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const store = await createRuntimeStateStore({ workspaceRoot });

    await store.upsertProviderSelection({
      worker: "kimi",
      validator: "codex",
    });

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "start", "Bind provider defaults"],
      {
        cwd: workspaceRoot,
      }
    );

    const mission = (await store.listMissions())[0];
    expect(command.stdout.includes("Mission bootstrapped:")).toBe(true);
    expect(mission?.providers).toEqual({
      worker: "kimi",
      validator: "codex",
    });
    expect((await store.listTasks(mission!.missionId)).map((task) => task.role)).toEqual([
      "kimi",
      "codex",
    ]);
  });

  it("queues the next milestone only after the current validate task passes", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-multi-state-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-multi-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const worker = new FakeWorkerAdapter("worker output");
    const validator = new FakeValidatorAdapter({
      verdict: "pass",
      summary: "Looks good",
      findings: [],
    });

    const bootstrapped = await bootstrapMission({
      prompt: "实现双阶段任务。1. 搭建 provider 2. 接入 validator",
      store,
    });

    expect(bootstrapped.mission.plan?.milestones.length).toBe(2);
    expect(bootstrapped.tasks.map((task) => task.title)).toEqual([
      "Milestone 1/2: 搭建 provider",
      "Validate milestone 1/2: 搭建 provider",
    ]);

    const firstStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });

    expect(firstStep.advancedTask?.taskType).toBe("work");
    expect(firstStep.createdTasks.length).toBe(0);

    const secondStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const missionAfterFirstValidate = await store.readMission(bootstrapped.mission.missionId);

    expect(secondStep.advancedTask?.taskType).toBe("validate");
    expect(secondStep.createdTasks.map((task) => task.title)).toEqual([
      "Milestone 2/2: 接入 validator",
      "Validate milestone 2/2: 接入 validator",
    ]);
    expect(missionAfterFirstValidate?.status).toBe("running");

    await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const fourthStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const missionAfterFinalValidate = await store.readMission(bootstrapped.mission.missionId);

    expect(fourthStep.advancedTask?.taskType).toBe("validate");
    expect(missionAfterFinalValidate?.status).toBe("succeeded");
  });

  it("runs the real main.ts start path through work and validate automatically when providers are available", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-start-run-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const codexExecLogPath = path.join(workspaceRoot, "codex-exec.log");
    const fakeKimiBinary = await createFakeKimiBinary(workspaceRoot, {
      promptStdout: "worker output from fake kimi\n",
    });
    const fakeCodexBinary = await createFakeCodexBinary(workspaceRoot, {
      execPayload: '{"verdict":"pass","summary":"validation passed","findings":[]}',
      execLogPath: codexExecLogPath,
      execStderr: "codex-stream: validating workspace\n",
    });
    const store = await createRuntimeStateStore({ workspaceRoot });

    const command = await execFileAsync(
      "bun",
      [
        repoPath("src", "main.ts"),
        "start",
        "Run automatically after bootstrap. 1. Build worker adapter 2. Run validator review",
      ],
      {
        cwd: workspaceRoot,
        env: {
          ...process.env,
          KIMI_BINARY: fakeKimiBinary,
          CODEX_BINARY: fakeCodexBinary,
          MISSION_CODEX_VALIDATOR_RUNNER: "",
        },
      }
    );

    const mission = (await store.listMissions())[0];
    const tasks = await store.listTasks(mission!.missionId);
    const codexExecLog = await readFile(codexExecLogPath, "utf8");

    expect(command.stdout.includes("Mission bootstrapped:")).toBe(true);
    expect(command.stdout.includes("Advanced task:")).toBe(true);
    expect(command.stdout.match(/Advanced task:/g)?.length).toBe(4);
    expect(command.stdout.includes("Milestone 1/2")).toBe(true);
    expect(command.stdout.includes("Milestone 2/2")).toBe(true);
    expect(command.stdout.includes("(validate/codex) -> succeeded")).toBe(true);
    expect(command.stderr.includes("worker output from fake kimi")).toBe(true);
    expect(command.stderr.includes("codex-stream: validating workspace")).toBe(true);
    expect(codexExecLog.trim().split("\n").length).toBe(2);
    expect(mission?.status).toBe("succeeded");
    expect(tasks.every((task) => task.status === "succeeded")).toBe(true);
  });

  it("emits heartbeat logs on the real main.ts resume path while validation is running", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-main-resume-heartbeat-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeCodexBinary = await createFakeCodexBinary(workspaceRoot, {
      execPayload: '{"verdict":"pass","summary":"validation passed","findings":[]}',
      execDelayMs: 120,
    });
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
      prompt: "Exercise heartbeat on main resume path",
      store,
    });

    await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "resume", bootstrapped.mission.missionId],
      {
        cwd: workspaceRoot,
        env: {
          ...process.env,
          CODEX_BINARY: fakeCodexBinary,
          MISSION_CODEX_VALIDATOR_RUNNER: "",
          MISSION_HEARTBEAT_INTERVAL_MS: "10",
        },
      }
    );

    expect(command.stdout.includes("Advanced task:")).toBe(true);
    expect(command.stderr.includes("Task still running:")).toBe(true);
  });

  it("fails the mission and validate task when validator startup throws instead of leaving the task running", async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-throw-state-"));
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "mission-flow-throw-ws-"));
    const store = await createRuntimeStateStore({ workspaceRoot, stateRoot });
    const worker = new FakeWorkerAdapter("worker output");
    const validator = new ThrowingValidatorAdapter();
    const bootstrapped = await bootstrapMission({
      prompt: "Handle validator startup throw",
      store,
    });

    await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator: new FakeValidatorAdapter({
        verdict: "warning",
        summary: "Need follow-up work",
        findings: [],
      }),
    });

    const secondStep = await resumeMission({
      missionId: bootstrapped.mission.missionId,
      store,
      worker,
      validator,
    });
    const mission = await store.readMission(bootstrapped.mission.missionId);
    const validateTask = (await store.listTasks(bootstrapped.mission.missionId)).find(
      (task) => task.taskType === "validate" && task.taskId === secondStep.advancedTask?.taskId
    );

    expect(secondStep.advancedTask?.taskType).toBe("validate");
    expect(secondStep.advancedTask?.status).toBe("failed");
    expect(validateTask?.status).toBe("failed");
    expect(mission?.status).toBe("failed");
    expect(validateTask?.detail?.includes("validator startup failed")).toBe(true);
  });
});
