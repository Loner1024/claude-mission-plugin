import { describe, expect, it } from "bun:test";
import type { ValidationSummary } from "../src/adapters/validator.js";
import {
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
