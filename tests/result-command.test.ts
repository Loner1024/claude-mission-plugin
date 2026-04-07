import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createRuntimeStateStore } from "../src/lib/state.js";
import { bootstrapMission } from "../src/orchestrator/runner.js";
import { repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

describe("mission result command", () => {
  it("renders the in-progress result message when mission has no final summary yet", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-result-pending-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const store = await createRuntimeStateStore({ workspaceRoot });
    const bootstrapped = await bootstrapMission({
      prompt: "Verify result output for pending mission",
      store,
    });

    const command = await execFileAsync(
      "bun",
      [repoPath("src", "main.ts"), "result", bootstrapped.mission.missionId],
      {
        cwd: workspaceRoot,
      }
    );

    expect(command.stdout.trim()).toBe(
      `Mission ${bootstrapped.mission.missionId} has no result yet.`
    );
  });

  it("renders the final mission summary after mission completion", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-result-complete-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const store = await createRuntimeStateStore({ workspaceRoot });
    const missionId = "mission-result-finished";
    const timestamp = "2026-04-08T04:30:00.000Z";

    await store.upsertMission({
      missionId,
      workspaceHash: store.workspaceHash,
      workspaceRoot,
      status: "succeeded",
      createdAt: timestamp,
      updatedAt: timestamp,
      result: {
        summary: "Mission completed successfully.",
        finishedAt: timestamp,
      },
    });

    const command = await execFileAsync("bun", [repoPath("src", "main.ts"), "result", missionId], {
      cwd: workspaceRoot,
    });

    expect(command.stdout.trim()).toBe(`Mission ${missionId} result: Mission completed successfully.`);
  });
});
