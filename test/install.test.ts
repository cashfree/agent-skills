import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

type Skill = { dir: string; fileName?: string; getTemplate: () => string };

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));

let ALL_SKILLS: Skill[];
let injectVersionMarker: (content: string, version: string) => string;
let generateManifestContent: (basePath: string, format: "markdown" | "kiro-steering") => string;

beforeAll(async () => {
    if (!existsSync(CLI)) {
        throw new Error("dist/ not found — run `npm run build` before `npm test`.");
    }
    ({ ALL_SKILLS } = (await import("../dist/skills.js")) as { ALL_SKILLS: Skill[] });
    ({ injectVersionMarker } = (await import("../dist/generators/utils.js")) as {
        injectVersionMarker: (content: string, version: string) => string;
    });
    ({ generateManifestContent } = (await import("../dist/templates/manifest.js")) as {
        generateManifestContent: (basePath: string, format: "markdown" | "kiro-steering") => string;
    });
});

const PREFIXED = [
    { framework: "claude-code", base: ".claude/skills", manifest: "CLAUDE.md", format: "markdown" },
    { framework: "kiro", base: ".kiro/skills", manifest: ".kiro/steering/cashfree.md", format: "kiro-steering" },
] as const;

// Install locations on main before Claude Code and Kiro got the prefix.
const UNCHANGED = [
    { framework: "cursor", base: ".cursor/cashfree-skills", manifest: ".cursor/rules/cashfree.mdc" },
    { framework: "codex", base: ".agents/skills/cashfree-skills", manifest: "AGENTS.md" },
    { framework: "opencode", base: ".opencode/skills/cashfree-skills", manifest: "AGENTS.md" },
    { framework: "vscode-copilot", base: ".github/skills/cashfree-skills", manifest: ".github/copilot-instructions.md" },
    { framework: "gemini-cli", base: ".gemini/skills/cashfree-skills", manifest: "GEMINI.md" },
    { framework: "antigravity", base: ".agent/skills/cashfree-skills", manifest: "AGENTS.md" },
    { framework: "copilot-cli", base: ".github/skills/cashfree-skills", manifest: ".github/copilot-instructions.md" },
];

const TEAM_SKILL = "---\nname: security-review\ndescription: Our own review checklist.\n---\n\nTeam content.\n";

function cli(...args: string[]): string {
    return execFileSync(process.execPath, [CLI, ...args], {
        env: { ...process.env, CASHFREE_SKILLS_UPGRADED: "1" },
        encoding: "utf8",
    });
}

function tempProject(): string {
    return mkdtempSync(join(tmpdir(), "cashfree-skills-"));
}

function write(root: string, file: string, content: string): void {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
}

function read(root: string, file: string): string {
    return readFileSync(join(root, file), "utf8");
}

function listFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        const p = join(dir, entry);
        if (statSync(p).isDirectory()) listFiles(p, acc);
        else acc.push(p);
    }
    return acc;
}

function expectedFiles(dirPrefix: string): string[] {
    return ALL_SKILLS.map((s) => `${dirPrefix}${s.dir}/${s.fileName ?? "SKILL.md"}`).sort();
}

const MD_PATH = /(?<![\w/.:-])(?:\.\.\/)*[\w.-]+(?:\/[\w.-]+)+\.md\b/g;

/**
 * Returns every `.md` path referenced in the installed skills and the manifest
 * that does not exist. A skill path resolves against the referring file's folder
 * or the skills folder; a manifest path resolves against the project root.
 */
function brokenReferences(root: string, base: string, manifest: string): string[] {
    const broken: string[] = [];
    const skillsRoot = join(root, base);
    for (const file of listFiles(skillsRoot)) {
        for (const ref of readFileSync(file, "utf8").match(MD_PATH) ?? []) {
            if (ref.includes("...")) continue;
            if (!existsSync(join(dirname(file), ref)) && !existsSync(join(skillsRoot, ref))) {
                broken.push(`${relative(root, file)} → ${ref}`);
            }
        }
    }
    for (const ref of read(root, manifest).match(MD_PATH) ?? []) {
        if (!existsSync(join(root, ref))) broken.push(`${manifest} → ${ref}`);
    }
    return broken;
}

function isIgnored(root: string, file: string): boolean {
    return spawnSync("git", ["check-ignore", "-q", file], { cwd: root }).status === 0;
}

describe.each(PREFIXED)("$framework install", ({ framework, base, manifest, format }) => {
    it("puts every skill in a cashfree- folder and ignores only those", () => {
        const root = tempProject();
        cli("add", "skills", "-p", root, "-f", framework);

        expect(listFiles(join(root, base)).map((f) => relative(join(root, base), f)).sort())
            .toEqual(expectedFiles("cashfree-"));
        expect(read(root, ".gitignore")).toBe(`${base}/cashfree-*/\n`);

        execFileSync("git", ["init", "-q"], { cwd: root });
        expect(isIgnored(root, `${base}/cashfree-getting-started/SKILL.md`)).toBe(true);
        expect(isIgnored(root, `${base}/cashfree-pg/apis/references/REFERENCE.md`)).toBe(true);
        expect(isIgnored(root, `${base}/release-notes/SKILL.md`)).toBe(false);
        expect(isIgnored(root, `${base}/getting-started/SKILL.md`)).toBe(false);
    });

    it("every skill path in the installed files and the manifest exists", () => {
        const root = tempProject();
        cli("add", "skills", "-p", root, "-f", framework);
        expect(read(root, manifest)).toContain(`${base}/cashfree-getting-started/SKILL.md`);
        expect(brokenReferences(root, base, manifest)).toEqual([]);
    });

    it("leaves team skills without the version marker alone on add and update", () => {
        const root = tempProject();
        const team = {
            [`${base}/security-review/SKILL.md`]: TEAM_SKILL,
            [`${base}/getting-started/SKILL.md`]: TEAM_SKILL.replace(/security-review/g, "getting-started"),
            [`${base}/getting-started/notes.md`]: "notes\n",
            [`${base}/cashfree-pg/SKILL.md`]: TEAM_SKILL.replace(/security-review/g, "cashfree-pg"),
        };
        for (const [file, content] of Object.entries(team)) write(root, file, content);

        const updateOutput = cli("update", "-p", root);
        expect(updateOutput).toContain("No installed Cashfree skills detected");

        const addOutput = cli("add", "skills", "-p", root, "-f", framework);
        expect(addOutput).toContain(`Skipped ${base}/cashfree-pg/ (no Cashfree version marker)`);
        expect(existsSync(join(root, base, "cashfree-getting-started/SKILL.md"))).toBe(true);
        expect(existsSync(join(root, base, "cashfree-pg/apis/SKILL.md"))).toBe(false);

        // Make the install look stale so update rewrites every file.
        const probe = `${base}/cashfree-getting-started/SKILL.md`;
        write(root, probe, read(root, probe).replace(/^cashfree-skills-version: .*$/m, "cashfree-skills-version: 0.0.1"));
        expect(cli("update", "-p", root)).toContain("v0.0.1 →");

        for (const [file, content] of Object.entries(team)) expect(read(root, file)).toBe(content);
        expect(readdirSync(join(root, base, "getting-started")).sort()).toEqual(["SKILL.md", "notes.md"]);
    });

    describe.each(["add", "update"])("migrating a 0.3.2 install with %s", (command) => {
        it("moves Cashfree folders and keeps everything else", () => {
            const root = tempProject();
            for (const s of ALL_SKILLS) {
                write(root, `${base}/${s.dir}/${s.fileName ?? "SKILL.md"}`, injectVersionMarker(s.getTemplate(), "0.3.2"));
            }
            write(root, `${base}/release-notes/SKILL.md`, TEAM_SKILL.replace(/security-review/g, "release-notes"));
            write(root, `${base}/pg/NOTES.md`, "our notes\n");
            write(root, ".gitignore", `node_modules/\n${base}/\n/${base}\n`);
            const ownNotes = `# Project\n\nSee ${base}/security-review/SKILL.md for our checklist.\n`;
            const oldManifest = generateManifestContent(base, format);
            write(root, manifest, format === "markdown" ? `${ownNotes}\n\n---\n\n${oldManifest}` : oldManifest);

            const output = command === "add"
                ? cli("add", "skills", "-p", root, "-f", framework)
                : cli("update", "-p", root);

            expect(output).toContain(`Removed ${base}/pg/apis/references/REFERENCE.md`);
            expect(output).toContain(`Removed ${base}/getting-started/`);
            expect(output).toContain(`Removed ${base}/ from .gitignore`);

            const installed = listFiles(join(root, base)).map((f) => relative(join(root, base), f)).sort();
            expect(installed).toEqual(
                [...expectedFiles("cashfree-"), "pg/NOTES.md", "release-notes/SKILL.md"].sort(),
            );
            expect(readdirSync(join(root, base, "pg"))).toEqual(["NOTES.md"]);
            expect(read(root, `${base}/pg/NOTES.md`)).toBe("our notes\n");

            expect(read(root, ".gitignore")).toBe(`node_modules/\n/${base}\n${base}/cashfree-*/\n`);
            if (format === "markdown") expect(read(root, manifest).startsWith(ownNotes)).toBe(true);
            expect(read(root, manifest)).toContain(`${base}/cashfree-getting-started/SKILL.md`);
            expect(brokenReferences(root, base, manifest)).toEqual(
                format === "markdown" ? [`${manifest} → ${base}/security-review/SKILL.md`] : [],
            );
        });
    });
});

describe.each(UNCHANGED)("$framework install", ({ framework, base, manifest }) => {
    it("keeps the cashfree-skills layout", () => {
        const root = tempProject();
        cli("add", "skills", "-p", root, "-f", framework);

        const files = listFiles(root).map((f) => relative(root, f)).sort();
        expect(files).toEqual([...expectedFiles(`${base}/`), ".gitignore", manifest].sort());
        expect(read(root, ".gitignore")).toBe(`${base}/\n`);
        expect(read(root, manifest)).toContain(`${base}/getting-started/SKILL.md`);
    });
});
