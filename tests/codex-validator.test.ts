import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodexAppServerValidatorAdapter } from "../src/adapters/codex-validator.js";

describe("CodexAppServerValidatorAdapter", () => {
  it("startValidation persists normalized summary and supports cross-instance reads by jobId handle", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-codex-validator-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const stateRootDir = path.join(tempRoot, "state");
    await mkdir(workspaceRoot, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    try {
      const adapter = new CodexAppServerValidatorAdapter({
        workspaceRoot,
        stateRootDir,
        runSession: async () => ({
          verdict: "fail",
          summary: "found issues",
          findings: [
            {
              severity: "error",
              title: "Broken contract",
              detail: "status field mismatched",
              file: "src/main.ts",
              line: 12,
            },
          ],
        }),
      });

      const started = await adapter.startValidation({
        missionId: "mission-123",
        workspaceRoot,
        cwd: workspaceRoot,
        prompt: "validate task output",
      });
      expect(started.status).toBe("completed");
      expect(started.jobId.length).toBeGreaterThan(0);

      const adapterInAnotherProcessLikeContext = new CodexAppServerValidatorAdapter({
        stateRootDir,
      });
      const result = await adapterInAnotherProcessLikeContext.getValidationResult(
        started.jobId
      );

      expect(result.id).toBe(started.jobId);
      expect(result.role).toBe("validator");
      expect(result.provider).toBe("codex");
      expect(result.status).toBe("completed");
      expect(result.input.prompt).toBe("validate task output");
      expect(result.input.cwd).toBe(workspaceRoot);
      expect(result.input.workspaceRoot).toBe(workspaceRoot);
      expect(result.validationSummary?.verdict).toBe("fail");
      expect(result.validationSummary?.summary).toBe("found issues");
      expect(result.validationSummary?.findings.length).toBe(1);
      expect(result.validationSummary?.findings[0]).toEqual({
        severity: "high",
        title: "Broken contract",
        detail: "status field mismatched",
        file: "src/main.ts",
        line: 12,
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("fails closed when validator runner is not configured", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-codex-validator-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const stateRootDir = path.join(tempRoot, "state");
    await mkdir(workspaceRoot, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    try {
      const adapter = new CodexAppServerValidatorAdapter({
        workspaceRoot,
        stateRootDir,
      });

      const started = await adapter.startValidation({
        missionId: "mission-default-runner",
        workspaceRoot,
        cwd: workspaceRoot,
        prompt: "validate task output",
      });
      expect(started.status).toBe("failed");

      const readAdapter = new CodexAppServerValidatorAdapter({ stateRootDir });
      const result = await readAdapter.getValidationResult(started.jobId);
      expect(result.status).toBe("failed");
      expect((result.error ?? "").includes("Codex validator runner is not configured")).toBe(
        true
      );
      expect(result.validationSummary).toBe(undefined);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("fails closed on malformed validation payload", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-codex-validator-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const stateRootDir = path.join(tempRoot, "state");
    await mkdir(workspaceRoot, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    try {
      const adapter = new CodexAppServerValidatorAdapter({
        workspaceRoot,
        stateRootDir,
        runSession: async () => ({
          summary: "missing verdict should fail",
          findings: [],
        }),
      });

      const started = await adapter.startValidation({
        missionId: "mission-malformed",
        workspaceRoot,
        cwd: workspaceRoot,
        prompt: "validate task output",
      });
      expect(started.status).toBe("failed");

      const readAdapter = new CodexAppServerValidatorAdapter({ stateRootDir });
      const result = await readAdapter.getValidationResult(started.jobId);
      expect(result.status).toBe("failed");
      expect(result.validationSummary).toBe(undefined);
      expect((result.error ?? "").includes("invalid validation verdict")).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
