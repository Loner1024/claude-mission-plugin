import path from "node:path";
import { fileURLToPath } from "node:url";
import { chmod, writeFile } from "node:fs/promises";

export const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export function repoPath(...parts: string[]): string {
  return path.join(repoRoot, ...parts);
}

export async function createFakeCodexBinary(root: string, options?: {
  loginStatusExitCode?: number;
  loginStatusStdout?: string;
  execPayload?: string;
}): Promise<string> {
  const binaryPath = path.join(root, "codex");
  const loginStatusExitCode = options?.loginStatusExitCode ?? 0;
  const loginStatusStdout = options?.loginStatusStdout ?? "Logged in using an API key - fake\n";
  const execPayload =
    options?.execPayload ?? '{"verdict":"pass","summary":"default codex runner passed","findings":[]}';

  await writeFile(
    binaryPath,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);

if (args[0] === "login" && args[1] === "status") {
  process.stdout.write(${JSON.stringify(loginStatusStdout)});
  process.exit(${loginStatusExitCode});
}

if (args[0] === "exec") {
  const outputIndex = args.findIndex((arg) => arg === "-o" || arg === "--output-last-message");
  if (outputIndex >= 0 && args[outputIndex + 1]) {
    fs.writeFileSync(args[outputIndex + 1], ${JSON.stringify(execPayload)} + "\\n", "utf8");
  } else {
    process.stdout.write(${JSON.stringify(execPayload)} + "\\n");
  }
  process.exit(0);
}

process.stderr.write("unexpected codex invocation: " + args.join(" ") + "\\n");
process.exit(1);
`,
    "utf8"
  );
  await chmod(binaryPath, 0o755);
  return binaryPath;
}
