import path from "node:path";
import chalk from "chalk";
import fs from "fs-extra";
import { getSkillsBasePath, getManifestConfig, getSkillDirPrefix, type Framework } from "./config.js";
import { generateManifestContent } from "./templates/manifest.js";
import {
    compareVersions,
    createManifestFile,
    createSkillFile,
    ensureGitignoreEntry,
    fetchLatestPublishedVersion,
    logRemoved,
    readInstalledSkillVersion,
    removeGitignoreLine,
} from "./generators/utils.js";
import { ALL_SKILLS } from "./skills.js";

export type InstalledState =
    | { state: "absent" }
    | { state: "legacy" }
    | { state: "versioned"; version: string };

const TOP_LEVEL_DIRS = [...new Set(ALL_SKILLS.map((s) => s.dir.split("/")[0]))];

/**
 * Inspects an existing installation by probing getting-started/SKILL.md.
 * Distinguishes three states:
 *   - { state: "absent" }            → nothing installed yet
 *   - { state: "legacy" }            → an older layout: no version marker (pre-versioning
 *                                      install), or unprefixed Claude Code / Kiro folders (0.3.x)
 *   - { state: "versioned", version} → file exists with an embedded version
 */
export async function detectInstalledState(
    projectPath: string,
    framework: Framework,
): Promise<InstalledState> {
    const skillsBasePath = getSkillsBasePath(framework);
    const prefix = getSkillDirPrefix(framework);
    const probe = path.join(projectPath, skillsBasePath, `${prefix}getting-started`, "SKILL.md");
    const version = await readInstalledSkillVersion(probe);
    if (version) return { state: "versioned", version };
    if (prefix) {
        // Every Cashfree install in .claude/skills or .kiro/skills carries the marker,
        // so an unmarked SKILL.md there is the team's own skill.
        const unprefixed = await findUnprefixedSkillDirs(projectPath, skillsBasePath);
        return unprefixed.length > 0 ? { state: "legacy" } : { state: "absent" };
    }
    return (await fs.pathExists(probe)) ? { state: "legacy" } : { state: "absent" };
}

/**
 * Returns the top-level folders a 0.3.x Claude Code / Kiro install wrote without
 * the prefix. Only folders whose SKILL.md carries the version marker count.
 */
async function findUnprefixedSkillDirs(projectPath: string, skillsBasePath: string): Promise<string[]> {
    const dirs: string[] = [];
    for (const dir of TOP_LEVEL_DIRS) {
        if (await readInstalledSkillVersion(path.join(projectPath, skillsBasePath, dir, "SKILL.md"))) {
            dirs.push(dir);
        }
    }
    return dirs;
}

/**
 * Points skill-to-skill references (`pg/webhooks/SKILL.md`,
 * `../../security-review/SKILL.md`) at the prefixed folders.
 */
export function prefixSkillPaths(content: string, prefix: string): string {
    if (!prefix) return content;
    const re = new RegExp(
        `(?<=^|[^\\w/.-]|\\.\\./)(${TOP_LEVEL_DIRS.join("|")})(?=/[\\w/.*-]*\\.md\\b)`,
        "gm",
    );
    return content.replace(re, `${prefix}$1`);
}

/**
 * If a newer version is published on npm, transparently re-launches the
 * CLI via `npx @cashfreepayments/agent-skills@<latest>` with the same
 * arguments. The current process exits when the child exits, so callers
 * after this should not run when an upgrade happens. The recursion is
 * guarded by an env var so the upgraded child doesn't re-check.
 */
export async function autoUpgradeIfStale(cliVersion: string): Promise<void> {
    if (process.env.CASHFREE_SKILLS_UPGRADED === "1") return;
    const latest = await fetchLatestPublishedVersion();
    if (!latest || compareVersions(latest, cliVersion) <= 0) return;

    console.log(
        chalk.yellow(
            `\n⬆ Newer version on npm (v${cliVersion} → v${latest}); upgrading and re-running...`,
        ),
    );

    const { spawn } = await import("node:child_process");
    await new Promise<void>((resolve) => {
        const child = spawn(
            "npx",
            ["-y", `@cashfreepayments/agent-skills@${latest}`, ...process.argv.slice(2)],
            {
                stdio: "inherit",
                env: { ...process.env, CASHFREE_SKILLS_UPGRADED: "1" },
                shell: process.platform === "win32",
            },
        );
        child.on("exit", (code) => process.exit(code ?? 0));
        child.on("error", () => {
            console.log(
                chalk.dim("   Failed to spawn npx; continuing with the locally installed version."),
            );
            resolve();
        });
    });
}

export async function installSkillsForFramework(
    framework: Framework,
    projectPath: string,
    cliVersion: string,
    overwrite: boolean,
): Promise<void> {
    const skillsBasePath = getSkillsBasePath(framework);
    const prefix = getSkillDirPrefix(framework);
    const unprefixed = prefix ? await findUnprefixedSkillDirs(projectPath, skillsBasePath) : [];

    const teamDirs = new Set<string>();
    for (const dir of prefix ? TOP_LEVEL_DIRS : []) {
        const probe = path.join(projectPath, skillsBasePath, prefix + dir, "SKILL.md");
        if ((await fs.pathExists(probe)) && !(await readInstalledSkillVersion(probe))) {
            teamDirs.add(dir);
            console.log(chalk.dim(`  Skipped ${path.join(skillsBasePath, prefix + dir)}/ (no Cashfree version marker)`));
        }
    }

    for (const { dir, fileName, getTemplate } of ALL_SKILLS) {
        if (teamDirs.has(dir.split("/")[0])) continue;
        await createSkillFile(
            projectPath,
            skillsBasePath,
            prefix + dir,
            () => prefixSkillPaths(getTemplate(), prefix),
            fileName,
            cliVersion,
            overwrite,
        );
    }

    if (unprefixed.length > 0) {
        await removeGitignoreLine(projectPath, `${skillsBasePath}/`);
    }
    await installManifestAndGitignore(framework, projectPath);
    // Without its prefixed copy, an old folder is the only copy of that skill.
    await removeUnprefixedSkills(projectPath, skillsBasePath, unprefixed.filter((dir) => !teamDirs.has(dir)));
}

/**
 * Writes the manifest and the .gitignore entry for an install. Claude Code and
 * Kiro ignore only the prefixed folders, so the team's own skills stay tracked.
 */
export async function installManifestAndGitignore(framework: Framework, projectPath: string): Promise<void> {
    const skillsBasePath = getSkillsBasePath(framework);
    const prefix = getSkillDirPrefix(framework);
    const manifestConfig = getManifestConfig(framework);

    if (prefix) await prefixManifestPaths(projectPath, manifestConfig.path, skillsBasePath, prefix);
    const manifestContent = generateManifestContent(skillsBasePath, manifestConfig.format, prefix);
    await createManifestFile(projectPath, manifestConfig.path, manifestContent);
    await ensureGitignoreEntry(projectPath, prefix ? `${skillsBasePath}/${prefix}*` : skillsBasePath);
}

/**
 * Rewrites unprefixed skill paths inside an existing Cashfree block of the
 * manifest. The block runs from its `## Cashfree Payments` heading to the next
 * H1/H2 heading or `---` line; the rest of the file is the project's.
 */
async function prefixManifestPaths(
    projectPath: string,
    manifestPath: string,
    skillsBasePath: string,
    prefix: string,
): Promise<void> {
    const fullPath = path.join(projectPath, manifestPath);
    if (!(await fs.pathExists(fullPath))) return;

    const existing = await fs.readFile(fullPath, "utf8");
    const start = existing.indexOf("## Cashfree Payments");
    if (start === -1) return;
    const headingEnd = existing.indexOf("\n", start);
    const next = headingEnd === -1 ? null : /^(#{1,2} |---[ \t]*$)/m.exec(existing.slice(headingEnd + 1));
    const end = next ? headingEnd + 1 + next.index : existing.length;

    const base = skillsBasePath.replace(/\./g, "\\.");
    const re = new RegExp(`${base}/(${TOP_LEVEL_DIRS.join("|")})/`, "g");
    const oldBlock = existing.slice(start, end);
    const block = oldBlock.replace(re, `${skillsBasePath}/${prefix}$1/`);
    if (block === oldBlock) return;

    await fs.writeFile(fullPath, existing.slice(0, start) + block + existing.slice(end));
    console.log(chalk.yellow(`  Updated ${manifestPath} (skill paths → ${skillsBasePath}/${prefix}*)`));
}

/**
 * Deletes the files a 0.3.x install wrote into unprefixed folders, then any
 * folder left empty. Files the CLI did not write, or without the version
 * marker, stay where they are.
 */
async function removeUnprefixedSkills(
    projectPath: string,
    skillsBasePath: string,
    dirs: string[],
): Promise<void> {
    for (const top of dirs) {
        const skills = ALL_SKILLS.filter((s) => s.dir.split("/")[0] === top);
        for (const { dir, fileName = "SKILL.md" } of skills) {
            const relativePath = path.join(skillsBasePath, dir, fileName);
            if (await readInstalledSkillVersion(path.join(projectPath, relativePath))) {
                await fs.remove(path.join(projectPath, relativePath));
                logRemoved(relativePath);
            }
        }
        // Deepest first, so a parent is empty once its children are gone.
        const skillDirs = [...new Set(skills.map((s) => s.dir))].sort(
            (a, b) => b.split("/").length - a.split("/").length,
        );
        for (const dir of skillDirs) {
            const fullPath = path.join(projectPath, skillsBasePath, dir);
            if ((await fs.pathExists(fullPath)) && (await fs.readdir(fullPath)).length === 0) {
                await fs.rmdir(fullPath);
                logRemoved(path.join(skillsBasePath, dir) + "/");
            }
        }
    }
}
