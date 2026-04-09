import { describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { KimiCliWorkerAdapter } from "../src/adapters/kimi-worker.js";

async function createFakeKimi(
  binDir: string,
  options?: { promptStdout?: string; promptStderr?: string }
): Promise<string> {
  const fakeKimiPath = path.join(binDir, "kimi");
  const promptStdout =
    options?.promptStdout ??
    "answer for: ${prompt}\\n\\nTo resume this session: kimi -r fake-session\\n";
  const promptStderr = options?.promptStderr ?? "";
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
const fs = require("node:fs");

if (process.env.FAKE_KIMI_ARGS_FILE) {
  fs.writeFileSync(process.env.FAKE_KIMI_ARGS_FILE, JSON.stringify(args), "utf8");
}

if (args.includes("--version")) {
  process.stdout.write("kimi version 1.0.0\\n");
  process.exit(0);
}

const promptIndex = args.findIndex((arg) => arg === "--prompt");
const prompt = promptIndex >= 0 ? args[promptIndex + 1] : "";
process.stdout.write(\`${promptStdout}\`);
if (${JSON.stringify(promptStderr)}) {
  process.stderr.write(${JSON.stringify(promptStderr)});
}
`;

  await writeFile(fakeKimiPath, script, "utf8");
  await chmod(fakeKimiPath, 0o755);
  return fakeKimiPath;
}

describe("KimiCliWorkerAdapter", () => {
  it("startTask persists completed job and getTaskResult can read it", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-kimi-adapter-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const binDir = path.join(tempRoot, "bin");
    const stateRootDir = path.join(tempRoot, "state");
    const argsFile = path.join(tempRoot, "args.json");

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeKimiBinary = await createFakeKimi(binDir);

    try {
      process.env.FAKE_KIMI_ARGS_FILE = argsFile;
      const adapter = new KimiCliWorkerAdapter({
        workspaceRoot,
        stateRootDir,
        binaryPath: fakeKimiBinary,
      });

      const started = await adapter.startTask({
        missionId: "mission-123",
        workspaceRoot,
        cwd: workspaceRoot,
        prompt: "inspect repository",
      });
      expect(started.status).toBe("completed");
      expect(started.jobId.length).toBeGreaterThan(0);

      const adapterInAnotherProcessLikeContext = new KimiCliWorkerAdapter({
        workspaceRoot,
        stateRootDir,
        binaryPath: fakeKimiBinary,
      });
      const fetched = await adapterInAnotherProcessLikeContext.getTaskResult(started.jobId);
      expect(fetched.id).toBe(started.jobId);
      expect(fetched.role).toBe("worker");
      expect(fetched.provider).toBe("kimi");
      expect(fetched.status).toBe("completed");
      expect(fetched.input.prompt).toBe("inspect repository");
      expect(fetched.input.cwd).toBe(workspaceRoot);
      expect(fetched.input.workspaceRoot).toBe(workspaceRoot);
      expect(fetched.output?.rawText).toBe("answer for: inspect repository");

      const capturedArgs = JSON.parse(await readFile(argsFile, "utf8")) as string[];
      expect(capturedArgs).toEqual(["--quiet", "--prompt", "inspect repository"]);
      expect((fetched.output?.rawText ?? "").includes("To resume this session:")).toBe(
        false
      );
    } finally {
      delete process.env.FAKE_KIMI_ARGS_FILE;
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("inspectAvailability reports availability by probing --version", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-kimi-adapter-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const binDir = path.join(tempRoot, "bin");
    const stateRootDir = path.join(tempRoot, "state");

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeKimiBinary = await createFakeKimi(binDir);

    try {
      const availableAdapter = new KimiCliWorkerAdapter({
        workspaceRoot,
        stateRootDir,
        binaryPath: fakeKimiBinary,
      });
      const available = await availableAdapter.inspectAvailability();
      expect(available.available).toBe(true);
      expect(available.message.includes("kimi version 1.0.0")).toBe(true);

      const unavailableAdapter = new KimiCliWorkerAdapter({
        workspaceRoot,
        stateRootDir,
        binaryPath: path.join(binDir, "missing-kimi"),
      });
      const unavailable = await unavailableAdapter.inspectAvailability();
      expect(unavailable.available).toBe(false);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("streams stdout and stderr chunks during startTask via callbacks", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "mission-kimi-adapter-stream-"));
    const workspaceRoot = path.join(tempRoot, "workspace");
    const binDir = path.join(tempRoot, "bin");
    const stateRootDir = path.join(tempRoot, "state");

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(path.join(workspaceRoot, "package.json"), "{}\n", "utf8");
    const fakeKimiBinary = await createFakeKimi(binDir, {
      promptStdout: "kimi stdout: task running\\n",
      promptStderr: "kimi stderr: trace info\\n",
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    try {
      const adapter = new KimiCliWorkerAdapter({
        workspaceRoot,
        stateRootDir,
        binaryPath: fakeKimiBinary,
        onStdoutChunk: (chunk) => {
          stdoutChunks.push(chunk);
        },
        onStderrChunk: (chunk) => {
          stderrChunks.push(chunk);
        },
      });

      const started = await adapter.startTask({
        missionId: "mission-stream",
        workspaceRoot,
        cwd: workspaceRoot,
        prompt: "stream me",
      });

      expect(started.status).toBe("completed");
      expect(stdoutChunks.join("").includes("kimi stdout: task running")).toBe(true);
      expect(stderrChunks.join("").includes("kimi stderr: trace info")).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
