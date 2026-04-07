import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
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

    expect(marketplace.plugins[0].name).toBe("mission");
    expect(plugin.name).toBe("mission");
    expect(settings.agent).toBe("mission-orchestrator");
  });
});
