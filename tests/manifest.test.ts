import { describe, expect, it } from "bun:test";
import { access, readFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();

describe("mission manifests", () => {
  it("loads the marketplace and mission plugin manifests", async () => {
    const marketplace = JSON.parse(
      await readFile(path.join(root, ".claude-plugin", "marketplace.json"), "utf8")
    );
    const plugin = JSON.parse(
      await readFile(
        path.join(root, "plugins", "mission", ".claude-plugin", "plugin.json"),
        "utf8"
      )
    );
    const settings = JSON.parse(
      await readFile(path.join(root, "plugins", "mission", "settings.json"), "utf8")
    );

    expect(Array.isArray(marketplace.plugins)).toBe(true);
    expect(marketplace.plugins.length).toBeGreaterThan(0);
    const listedPlugin = marketplace.plugins[0];
    expect(listedPlugin.name).toBe("mission");
    expect(listedPlugin.source).toBe("./plugins/mission");
    expect(plugin.name).toBe("mission");
    expect(settings.agent).toBe("mission-orchestrator");

    const sourceDir = path.join(root, listedPlugin.source);
    await access(sourceDir);
  });
});
