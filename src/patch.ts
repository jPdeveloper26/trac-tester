import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, parsePatch } from "diff";

// Patches on Trac are diffs against wordpress-develop, where the code lives under src/
// and tests under tests/. A WordPress build has the same files without the src/ prefix,
// so the patch is applied to the build with that prefix removed. Test files and the
// JavaScript and CSS sources that only exist in wordpress-develop are skipped, and
// reported as skipped.

export interface PatchFileResult {
    file: string;
    status: "applied" | "skipped" | "failed";
    reason?: string;
}

export interface PatchResult {
    ok: boolean;
    files: PatchFileResult[];
}

function stripPrefix(name: string | undefined): string | undefined {
    if (!name || name === "/dev/null") return undefined;
    return name.replace(/^[ab]\//, "");
}

export function buildPath(sourcePath: string): string | null {
    if (!sourcePath.startsWith("src/")) return null;
    const path = sourcePath.slice("src/".length);
    // Built from other sources; editing them in a build has no effect or doesn't exist.
    if (path.startsWith("js/_enqueues/") || path.startsWith("js/")) return null;
    return path;
}

export function applyDiff(diffText: string, siteDir: string): PatchResult {
    const patches = parsePatch(diffText);
    if (!patches.length) return { ok: false, files: [{ file: "(diff)", status: "failed", reason: "The diff has no files in it." }] };

    const files: PatchFileResult[] = [];
    for (const patch of patches) {
        const source = stripPrefix(patch.newFileName) ?? stripPrefix(patch.oldFileName) ?? "(unknown)";
        const target = buildPath(source);
        if (!target) {
            files.push({ file: source, status: "skipped", reason: source.startsWith("tests/") ? "test file" : "not part of a WordPress build" });
            continue;
        }

        const full = join(siteDir, target);
        const deleted = patch.newFileName === "/dev/null";
        const created = patch.oldFileName === "/dev/null";
        if (deleted) {
            rmSync(full, { force: true });
            files.push({ file: source, status: "applied" });
            continue;
        }
        if (!created && !existsSync(full)) {
            files.push({ file: source, status: "failed", reason: `${target} does not exist in this WordPress build` });
            continue;
        }

        const original = created ? "" : readFileSync(full, "utf8");
        // jsdiff looks for each hunk near its line number and moves outward, so patches
        // still apply when trunk has moved on since the PR was opened.
        const result = applyPatch(original, patch, { fuzzFactor: 0 });
        if (result === false) {
            files.push({ file: source, status: "failed", reason: "the patch doesn't apply to this version of the file (it has changed since the PR was written)" });
            continue;
        }
        writeFileSync(full, result);
        files.push({ file: source, status: "applied" });
    }

    const applied = files.filter((file) => file.status === "applied").length;
    const failed = files.some((file) => file.status === "failed");
    if (!applied && !failed) files.push({ file: "(diff)", status: "failed", reason: "No file in the diff is part of a WordPress build." });
    return { ok: !failed && applied > 0, files };
}

export function formatPatchResult(result: PatchResult): string {
    return result.files.map((file) => `${file.status.padEnd(7)} ${file.file}${file.reason ? ` (${file.reason})` : ""}`).join("\n");
}
