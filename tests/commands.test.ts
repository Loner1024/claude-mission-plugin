import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

async function readPluginFile(...parts: string[]): Promise<string> {
  return readFile(path.join(process.cwd(), "plugins", "mission", ...parts), "utf8");
}

describe("mission command wrappers", () => {
  it("wires setup, status, result, and cancel through runtime-only wrappers", async () => {
    for (const command of ["setup", "status", "result", "cancel"]) {
      const content = await readPluginFile("commands", `${command}.md`);
      expect(content).toMatch(/disable-model-invocation:\s*true/);
      expect(content).toMatch(/mission-companion\.js/);
      expect(content).toMatch(new RegExp(`${command} --stdin <<'`));
    }
  });

  it("keeps start and resume as model-driven orchestrator entrypoints", async () => {
    for (const command of ["start", "resume"]) {
      const content = await readPluginFile("commands", `${command}.md`);
      expect(content).not.toMatch(/disable-model-invocation:\s*true/);
      expect(content).toMatch(/mission-companion\.js/);
    }
  });

  it("defines the mission orchestrator agent", async () => {
    const agent = await readPluginFile("agents", "mission-orchestrator.md");
    expect(agent).toMatch(/Claude 只能作为 orchestrator/);
    expect(agent).toMatch(/work.*validate/s);
  });
});
