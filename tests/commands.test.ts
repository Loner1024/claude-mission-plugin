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

  it("wires start through a plan-first wrapper that still delegates to runtime", async () => {
    const content = await readPluginFile("commands", "start.md");
    const frontMatter = readFrontMatter(content);
    expect(frontMatter).toMatch(/disable-model-invocation:\s*false/);
    expect(frontMatter).toMatch(/allowed-tools:\s*Bash\(bun:\*\)/);
    expect(content).toMatch(/mission-companion\.js/);
    expect(content).toMatch(/start --stdin <<'/);
    expect(content.includes("<GENERATED_MISSION_PLAN_PAYLOAD>")).toBe(true);
  });

  it("wires resume through a runtime-only wrapper", async () => {
    const content = await readPluginFile("commands", "resume.md");
    const frontMatter = readFrontMatter(content);
    expect(frontMatter).toMatch(/disable-model-invocation:\s*true/);
    expect(content).toMatch(/mission-companion\.js/);
    expect(content).toMatch(/resume --stdin <<'/);
  });

  it("documents start as plan-first and resume as runtime-only", async () => {
    const start = await readPluginFile("commands", "start.md");
    const resume = await readPluginFile("commands", "resume.md");

    expect(start.includes("Plan-first wrapper")).toBe(true);
    expect(start.includes("mission-orchestrator planning style")).toBe(true);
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
