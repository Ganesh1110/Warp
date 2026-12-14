import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverCustomizations, formatCustomizationsPrompt } from "../src/customizations.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Antigravity-standard customizations discovery", () => {
  it("discovers hierarchical rules from .git root to workspace and deduplicates symlinks", () => {
    const root = makeTempDir("agy-cust-");
    const repo = join(root, "repo");
    const sub = join(repo, "packages", "app");
    const globalDir = join(root, "global");

    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, ".agents", "rules"), { recursive: true });
    mkdirSync(sub, { recursive: true });
    mkdirSync(globalDir, { recursive: true });

    writeFileSync(join(globalDir, "GEMINI.md"), "Global rule content", "utf8");
    writeFileSync(join(repo, "AGENTS.md"), "Repo AGENTS rule", "utf8");
    writeFileSync(join(sub, "GEMINI.md"), "Subpackage GEMINI rule", "utf8");
    writeFileSync(
      join(repo, ".agents", "rules", "security.md"),
      "---\ntrigger: model_decision\ndescription: Security checklist\n---\nCheck auth.",
      "utf8",
    );
    // Symlink duplicate should be deduplicated
    symlinkSync(join(repo, "AGENTS.md"), join(sub, "AGENTS.md"));

    const bundle = discoverCustomizations({ workspacePath: sub, globalConfigDir: globalDir });

    expect(bundle.alwaysOnRules.map((r) => r.name)).toEqual(["GEMINI.md", "AGENTS.md", "GEMINI.md"]);
    expect(bundle.alwaysOnRules.map((r) => r.scope)).toEqual(["global", "workspace", "workspace"]);
    expect(bundle.modelDecisionRules).toHaveLength(1);
    expect(bundle.modelDecisionRules[0]?.name).toBe("security");
    expect(bundle.modelDecisionRules[0]?.description).toBe("Security checklist");
  });

  it("loads skills with progressive disclosure and workspace precedence over global", () => {
    const root = makeTempDir("agy-skills-");
    const repo = join(root, "repo");
    const globalDir = join(root, "global");

    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, ".agents", "skills", "deploy"), { recursive: true });
    mkdirSync(join(globalDir, "skills", "deploy"), { recursive: true });
    mkdirSync(join(globalDir, "skills", "lint"), { recursive: true });

    writeFileSync(
      join(globalDir, "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\ndescription: Global deploy\n---\nGLOBAL BODY",
      "utf8",
    );
    writeFileSync(
      join(repo, ".agents", "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\ndescription: Workspace deploy\n---\nWORKSPACE SECRET BODY",
      "utf8",
    );
    writeFileSync(
      join(globalDir, "skills", "lint", "SKILL.md"),
      "---\nname: lint\ndescription: Run linter\n---\nLINT BODY",
      "utf8",
    );

    const bundle = discoverCustomizations({ workspacePath: repo, globalConfigDir: globalDir });
    expect(bundle.skills.map((s) => s.name).sort()).toEqual(["deploy", "lint"]);
    const deploy = bundle.skills.find((s) => s.name === "deploy");
    expect(deploy?.scope).toBe("workspace");
    expect(deploy?.description).toBe("Workspace deploy");

    const prompt = formatCustomizationsPrompt(bundle);
    expect(prompt).toContain("Workspace deploy");
    expect(prompt).toContain("Run linter");
    expect(prompt).not.toContain("WORKSPACE SECRET BODY");
    expect(prompt).not.toContain("LINT BODY");
  });
});
