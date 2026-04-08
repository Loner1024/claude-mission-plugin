import { describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createFakeCodexBinary, repoPath } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

async function createFakeKimiBinary(root: string): Promise<string> {
  const binaryPath = path.join(root, "kimi");
  await writeFile(
    binaryPath,
    `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("kimi version test-fixture\\n");
  process.exit(0);
}
process.stderr.write("unexpected invocation\\n");
process.exit(1);
`,
    "utf8"
  );
  await chmod(binaryPath, 0o755);
  return binaryPath;
}

describe("mission setup command", () => {
  it("reports unavailable local providers when binaries or runner are missing", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-setup-missing-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");

    const command = await execFileAsync("bun", [repoPath("src", "main.ts"), "setup"], {
      cwd: workspaceRoot,
      env: {
        ...process.env,
        KIMI_BINARY: path.join(workspaceRoot, "missing-kimi"),
        CODEX_BINARY: path.join(workspaceRoot, "missing-codex"),
        MISSION_CODEX_VALIDATOR_RUNNER: "",
      },
    });

    expect(command.stdout.includes("Mission runtime setup")).toBe(true);
    expect(command.stdout.includes("- kimi worker: unavailable")).toBe(true);
    expect(command.stdout.includes("- codex validator: unavailable")).toBe(true);
    expect(command.stdout.includes("Selected defaults:")).toBe(true);
    expect(command.stdout.includes("- worker: kimi")).toBe(true);
    expect(command.stdout.includes("- validator: codex")).toBe(true);
    expect(command.stdout.includes("MISSION_CODEX_VALIDATOR_RUNNER")).toBe(true);
  });

  it("reports available local providers when kimi and validator runner are configured", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-setup-ready-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeKimiBinary = await createFakeKimiBinary(workspaceRoot);
    const fakeRunnerPath = path.join(workspaceRoot, "validator-runner.js");
    await writeFile(fakeRunnerPath, "console.log('{}');\n", "utf8");

    const command = await execFileAsync("bun", [repoPath("src", "main.ts"), "setup"], {
      cwd: workspaceRoot,
      env: {
        ...process.env,
        KIMI_BINARY: fakeKimiBinary,
        MISSION_CODEX_VALIDATOR_RUNNER: fakeRunnerPath,
      },
    });

    expect(
      command.stdout.includes("- kimi worker: available (local cli, kimi version test-fixture)")
    ).toBe(true);
    expect(
      command.stdout.includes(`- codex validator: available (runner: ${fakeRunnerPath})`)
    ).toBe(true);
    expect(command.stdout.includes("Selected defaults:")).toBe(true);
  });

  it("reports available local providers when kimi and default codex runner are available", async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "mission-setup-default-runner-"));
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeKimiBinary = await createFakeKimiBinary(workspaceRoot);
    const fakeCodexBinary = await createFakeCodexBinary(workspaceRoot);

    const command = await execFileAsync("bun", [repoPath("src", "main.ts"), "setup"], {
      cwd: workspaceRoot,
      env: {
        ...process.env,
        KIMI_BINARY: fakeKimiBinary,
        CODEX_BINARY: fakeCodexBinary,
        MISSION_CODEX_VALIDATOR_RUNNER: "",
      },
    });

    expect(
      command.stdout.includes("- kimi worker: available (local cli, kimi version test-fixture)")
    ).toBe(true);
    expect(
      command.stdout.includes("- codex validator: available (default codex cli, Logged in using an API key - fake)")
    ).toBe(true);
    expect(command.stdout.includes("Selected defaults:")).toBe(true);
  });
});
