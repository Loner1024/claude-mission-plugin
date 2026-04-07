import type { MissionRecord, TaskRecord, TaskStatus } from "../types/mission.js";

type RenderMissionStatusInput = {
  mission: MissionRecord;
  tasks: TaskRecord[];
};

const TASK_STATUS_ORDER: TaskStatus[] = [
  "running",
  "blocked",
  "pending",
  "succeeded",
  "failed",
  "canceled",
];

function statusCount(tasks: TaskRecord[], status: TaskStatus): number {
  return tasks.filter((task) => task.status === status).length;
}

function sortTasks(tasks: TaskRecord[]): TaskRecord[] {
  return [...tasks].sort((a, b) => {
    const byStatus =
      TASK_STATUS_ORDER.indexOf(a.status) - TASK_STATUS_ORDER.indexOf(b.status);
    if (byStatus !== 0) {
      return byStatus;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function renderMissionStatus(input: RenderMissionStatusInput): string {
  const tasks = sortTasks(input.tasks);
  const doneCount = tasks.filter((task) => task.status === "succeeded").length;
  const lines: string[] = [
    `Tasks: ${tasks.length} total | done ${doneCount} | running ${statusCount(tasks, "running")} | pending ${statusCount(tasks, "pending")} | blocked ${statusCount(tasks, "blocked")} | failed ${statusCount(tasks, "failed")} | canceled ${statusCount(tasks, "canceled")}`,
  ];

  if (tasks.length === 0) {
    lines.push("- No tasks recorded yet.");
  } else {
    for (const task of tasks) {
      lines.push(
        `- [${task.status}] ${task.taskId} (${task.taskType}/${task.role}) ${task.title}`
      );
    }
  }

  lines.push(`Mission: ${input.mission.missionId} (${input.mission.status})`);
  lines.push(`Updated: ${input.mission.updatedAt}`);
  if (input.mission.result?.summary) {
    lines.push(`Result: ${input.mission.result.summary}`);
  }

  return lines.join("\n");
}
