import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { ensureWordPress } from "./wordpress.ts";

// Read-only access to the WordPress build the agent is testing (without the patch).

function resolveInside(root: string, path: string): string | null {
    const clean = normalize(path.replace(/^\/+/, "").replace(/^wordpress\//, ""));
    if (clean.startsWith("..") || clean.includes(`..${sep}`)) return null;
    return join(root, clean);
}

export async function readCoreFile(version: string, path: string, startLine = 1, endLine?: number): Promise<string> {
    const root = await ensureWordPress(version);
    const file = resolveInside(root, path);
    if (!file || !existsSync(file) || !statSync(file).isFile()) return `No file ${path} in WordPress ${version}.`;
    const lines = readFileSync(file, "utf8").split("\n");
    const start = Math.max(1, Math.floor(Number.isFinite(startLine) ? startLine : 1));
    if (start > lines.length) return `${path} in WordPress ${version} has only ${lines.length} lines.`;
    const requestedEnd = endLine != null && Number.isFinite(endLine) && endLine >= start ? Math.floor(endLine) : start + 149;
    const end = Math.min(lines.length, requestedEnd, start + 249);
    const body = lines
        .slice(start - 1, end)
        .map((line, index) => `${String(start + index).padStart(5)}  ${line}`)
        .join("\n");
    return `${path} (WordPress ${version}), lines ${start}-${end} of ${lines.length}:\n${body}`;
}

export async function searchCore(version: string, pattern: string, pathPrefix = ""): Promise<string> {
    if (!pattern || pattern.length < 3) return "Search for at least 3 characters.";
    const root = await ensureWordPress(version);
    const base = resolveInside(root, pathPrefix);
    if (!base || !existsSync(base)) return `No path ${pathPrefix} in WordPress ${version}.`;

    const hits: string[] = [];
    const needle = pattern.toLowerCase();
    const searchFile = (full: string) => {
        const lines = readFileSync(full, "utf8").split("\n");
        for (const [index, line] of lines.entries()) {
            if (line.toLowerCase().includes(needle)) {
                hits.push(`${full.slice(root.length + 1).split(sep).join("/")}:${index + 1}: ${line.trim().slice(0, 200)}`);
                if (hits.length >= 40) return;
            }
        }
    };
    const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (hits.length >= 40) return;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith(".php")) searchFile(full);
        }
    };
    if (statSync(base).isDirectory()) walk(base);
    else searchFile(base);
    if (!hits.length) return `No matches for "${pattern}" in WordPress ${version}${pathPrefix ? ` under ${pathPrefix}` : ""}.`;
    return `${hits.length >= 40 ? "First 40 matches" : `${hits.length} matches`} for "${pattern}" in WordPress ${version}:\n${hits.join("\n")}`;
}
