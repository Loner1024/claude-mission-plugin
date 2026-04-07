import { describe, expect, it } from "bun:test";
import { renderMissionStatus } from "../src/lib/render.js";
import type { MissionRecord, TaskRecord } from "../src/types/mission.js";

const mission: MissionRecord = {
  missionId: "mission-render-1",
  workspaceHash: "workspace-hash",
  workspaceRoot: "/tmp/ws",
  status: "running",
  createdAt: "2026-04-08T00:00:00.000Z",
  updatedAt: "2026-04-08T00:00:10.000Z",
};

const tasks: TaskRecord[] = [
  {
    missionId: "mission-render-1",
    taskId: "task-work-1",
    taskType: "work",
    role: "kimi",
    status: "running",
    title: "implement feature",
    createdAt: "2026-04-08T00:00:00.000Z",
    updatedAt: "2026-04-08T00:00:05.000Z",
  },
  {
    missionId: "mission-render-1",
    taskId: "task-validate-1",
    taskType: "validate",
    role: "codex",
    status: "pending",
    title: "validate result",
    createdAt: "2026-04-08T00:00:01.000Z",
    updatedAt: "2026-04-08T00:00:06.000Z",
  },
];

describe("renderMissionStatus", () => {
  it("renders task-first progress and includes mission metadata after task list", () => {
    const output = renderMissionStatus({
      mission,
      tasks,
    });
    const lines = output.split("\n");

    expect(lines[0]).toMatch(/^Tasks:/);
    expect(output).toMatch(/\[running\] task-work-1/);
    expect(output).toMatch(/\[pending\] task-validate-1/);
    expect(output).toMatch(/Mission: mission-render-1 \(running\)/);

    const missionLineIndex = lines.findIndex((line) => line.startsWith("Mission:"));
    const taskLineIndex = lines.findIndex((line) => line.includes("task-work-1"));
    expect(taskLineIndex < missionLineIndex).toBe(true);
  });

  it("renders empty task placeholder for missions without tasks", () => {
    const output = renderMissionStatus({
      mission,
      tasks: [],
    });

    expect(output).toMatch(/^Tasks: 0 total/);
    expect(output).toMatch(/No tasks recorded yet\./);
  });
});
