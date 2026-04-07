import { createHash } from "node:crypto";
import { access, realpath } from "node:fs/promises";
import path from "node:path";

async function exists(candidate: string): Promise<boolean> {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

export async function resolveWorkspaceRoot(
  startDir: string = process.cwd()
): Promise<string> {
  let cursor = path.resolve(startDir);

  while (true) {
    const hasGitDir = await exists(path.join(cursor, ".git"));
    const hasPackageJson = await exists(path.join(cursor, "package.json"));
    if (hasGitDir || hasPackageJson) {
      return realpath(cursor);
    }

    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return realpath(path.resolve(startDir));
    }

    cursor = parent;
  }
}

export async function hashWorkspaceRoot(workspaceRoot: string): Promise<string> {
  const canonicalRoot = await realpath(path.resolve(workspaceRoot));
  return createHash("sha256").update(canonicalRoot).digest("hex");
}
