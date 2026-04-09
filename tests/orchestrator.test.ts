import { describe, expect, it } from "bun:test";
import type { ValidationSummary } from "../src/adapters/validator.js";
import {
  buildMissionPlan,
  buildInitialTasks,
  queueFollowUpAfterValidation,
} from "../src/orchestrator/plan.js";

describe("orchestrator plan", () => {
  it("builds task-first initial tasks with work before validate", () => {
    const missionId = "mission-1";
    const prompt = "Implement mission bootstrap";

    const tasks = buildInitialTasks(missionId, prompt);

    expect(tasks.length).toBe(2);
    expect(tasks.map((task) => task.taskType)).toEqual(["work", "validate"]);
    expect(tasks.map((task) => task.role)).toEqual(["kimi", "codex"]);
    expect(tasks.every((task) => task.missionId === missionId)).toBe(true);
    expect(tasks.every((task) => task.status === "pending")).toBe(true);
    expect(tasks[0].detail?.includes(prompt)).toBe(true);
    expect(tasks[1].detail?.includes("validator")).toBe(true);
    expect(tasks[0].detail?.includes("work -> validate -> repair")).toBe(true);
    expect(tasks[0].detail?.includes("TDD")).toBe(true);
    expect(tasks[1].detail?.includes("Output contract")).toBe(true);
  });

  it("extracts numbered milestones and bootstraps the first task pair from milestone one", () => {
    const missionId = "mission-multi";
    const prompt =
      "knowledge-core 一期迁移。任务列表： 1. 添加业务库 DB 连接 2. 实现真实 DBSourceBindingResolver 3. 接入火山检索";

    const plan = buildMissionPlan(prompt);
    const tasks = buildInitialTasks(missionId, prompt);

    expect(plan.milestones.map((milestone) => milestone.title)).toEqual([
      "添加业务库 DB 连接",
      "实现真实 DBSourceBindingResolver",
      "接入火山检索",
    ]);
    expect(tasks.length).toBe(2);
    expect(tasks[0].title.includes("Milestone 1/3")).toBe(true);
    expect(tasks[0].title.includes("添加业务库 DB 连接")).toBe(true);
    expect(tasks[1].title.includes("Validate milestone 1/3")).toBe(true);
    expect(tasks[0].detail?.includes("Current milestone: 添加业务库 DB 连接")).toBe(true);
    expect(tasks[1].detail?.includes("Current milestone: 添加业务库 DB 连接")).toBe(true);
  });

  it("queues a repair work task after failed validation summary", () => {
    const missionId = "mission-2";
    const summary: ValidationSummary = {
      verdict: "fail",
      summary: "Need follow-up fixes",
      findings: [
        {
          severity: "high",
          title: "Broken sequencing",
          detail: "validate ran before work completed",
          file: "src/main.ts",
          line: 42,
        },
      ],
    };

    const tasks = queueFollowUpAfterValidation(missionId, summary);

    expect(tasks.length).toBe(1);
    expect(tasks[0].missionId).toBe(missionId);
    expect(tasks[0].taskType).toBe("work");
    expect(tasks[0].role).toBe("kimi");
    expect(tasks[0].status).toBe("pending");
    expect(tasks[0].title.includes("repair")).toBe(true);
    expect(tasks[0].detail?.includes("Broken sequencing")).toBe(true);
    expect(tasks[0].detail?.includes("Need follow-up fixes")).toBe(true);
  });
});
