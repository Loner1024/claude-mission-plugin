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

  it("keeps start and resume as model-driven orchestrator entrypoints", async () => {
    for (const command of ["start", "resume"]) {
      const content = await readPluginFile("commands", `${command}.md`);
      const frontMatter = readFrontMatter(content);
      expect(frontMatter).not.toMatch(/disable-model-invocation:\s*true/);
      expect(content).toMatch(/mission-companion\.js/);
      expect(content).toMatch(new RegExp(`${command} --stdin <<'`));
    }
  });

  it("tells the orchestrator to stay runtime-driven instead of editing directly", async () => {
    const start = await readPluginFile("commands", "start.md");
    const resume = await readPluginFile("commands", "resume.md");

    expect(start.includes("Do not edit files directly")).toBe(true);
    expect(start.includes("Never use Claude Agent/Task subagents")).toBe(true);
    expect(start.includes("continue advancing runtime tasks automatically")).toBe(true);
    expect(resume.includes("Do not edit files directly")).toBe(true);
    expect(resume.includes("Never use Claude Agent/Task subagents")).toBe(true);
  });

  it("defines the mission orchestrator agent", async () => {
    const agent = await readPluginFile("agents", "mission-orchestrator.md");
    expect(agent).toMatch(/Claude 只能作为 orchestrator/);
    expect(agent).toMatch(/Never use Claude Agent\/Task subagents/);
    expect(agent).toMatch(/work.*validate/s);
  });
});
