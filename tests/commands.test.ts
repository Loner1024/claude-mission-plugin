import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { repoPath } from "./test-helpers.js";

async function readPluginFile(...parts: string[]): Promise<string> {
  return readFile(repoPath("plugins", "mission", ...parts), "utf8");
}

function readFrontMatter(markdown: string): string {
  const match = markdown.match(/^---\n([\s\S]*?)\n---/);
  expect(match).not.toBeNull();
  return match![1];
}

describe("mission command wrappers", () => {
  it("wires setup, status, result, and cancel through runtime-only wrappers", async () => {
    for (const command of ["setup", "status", "result", "cancel", "providers"]) {
      const content = await readPluginFile("commands", `${command}.md`);
      const frontMatter = readFrontMatter(content);
      expect(frontMatter).toMatch(/disable-model-invocation:\s*true/);
      expect(content).toMatch(/mission-companion\.js/);
      expect(content).toMatch(new RegExp(`${command} --stdin <<'`));
    }
  });

  it("wires start and resume through runtime-only wrappers", async () => {
    for (const command of ["start", "resume"]) {
      const content = await readPluginFile("commands", `${command}.md`);
      const frontMatter = readFrontMatter(content);
      expect(frontMatter).toMatch(/disable-model-invocation:\s*true/);
      expect(content).toMatch(/mission-companion\.js/);
      expect(content).toMatch(new RegExp(`${command} --stdin <<'`));
    }
  });

  it("documents start/resume as runtime-only wrappers", async () => {
    const start = await readPluginFile("commands", "start.md");
    const resume = await readPluginFile("commands", "resume.md");

    expect(start.includes("Runtime-only wrapper")).toBe(true);
    expect(start.includes("auto-advance the work/validate loop")).toBe(true);
    expect(resume.includes("Runtime-only wrapper")).toBe(true);
    expect(resume.includes("latest active mission")).toBe(true);
  });

  it("defines the mission orchestrator agent", async () => {
    const agent = await readPluginFile("agents", "mission-orchestrator.md");
    expect(agent).toMatch(/Claude 只能作为 orchestrator/);
    expect(agent).toMatch(/Never use Claude Agent\/Task subagents/);
    expect(agent).toMatch(/work.*validate/s);
  });
});
