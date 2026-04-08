import { describe, expect, it } from "bun:test";
import { access, readFile } from "node:fs/promises";
import { repoPath } from "./test-helpers.js";

describe("mission manifests", () => {
  it("loads the marketplace and mission plugin manifests", async () => {
    const marketplace = JSON.parse(
      await readFile(repoPath(".claude-plugin", "marketplace.json"), "utf8")
    );
    const plugin = JSON.parse(
      await readFile(repoPath("plugins", "mission", ".claude-plugin", "plugin.json"), "utf8")
    );
    const settings = JSON.parse(
      await readFile(repoPath("plugins", "mission", "settings.json"), "utf8")
    );

    expect(Array.isArray(marketplace.plugins)).toBe(true);
    expect(marketplace.plugins.length).toBeGreaterThan(0);
    const listedPlugin = marketplace.plugins.find(
      (candidate: { name?: string }) => candidate.name === "mission"
    );
    expect(listedPlugin).toBeDefined();
    if (!listedPlugin) {
      throw new Error("mission plugin is missing from marketplace");
    }
    expect(listedPlugin.name).toBe("mission");
    expect(listedPlugin.source).toBe("./plugins/mission");
    expect(plugin.name).toBe("mission");
    expect(settings.agent).toBe("mission-orchestrator");

    const sourceDir = repoPath(listedPlugin.source);
    await access(sourceDir);
  });

  it("ships the mission runtime bundle inside the plugin directory", async () => {
    const packageJson = JSON.parse(await readFile(repoPath("package.json"), "utf8"));
    expect(
      String(packageJson.scripts.build).includes("plugins/mission/dist/mission-companion.js")
    ).toBe(true);
    await access(repoPath("plugins", "mission", "dist", "mission-companion.js"));
  });
});
