import type { CaseResult, CheckOutput } from "./check.ts";
import type { ComparisonResult } from "./harness.ts";

// The Trac test report is built from the recorded results, never from a model's words, so
// every value in the table is one the check actually produced. A model (or a person) only
// adds a verdict per case and notes.

export type CaseVerdict = "fixed" | "unchanged" | "still_broken" | "regression";

export interface CaseRow {
    label: string;
    before: string;
    after: string;
    changed: boolean;
}

export interface ReportInput {
    ticket: { id: number; summary?: string };
    pr?: number;
    result: ComparisonResult;
    verdicts?: Record<string, { verdict: CaseVerdict; note?: string }>;
    notes?: string[];
    steps?: string[];
    // Who or what wrote the check, for the disclosure line, e.g. "ollama:qwen3:8b".
    checkAuthor?: string;
}

const MAX_CELL = 90;

export function formatValue(result: CaseResult | undefined): string {
    if (!result) return "(not run)";
    if (result.error) return `error: ${result.error}`;
    const value = result.value;
    if (value === null || value === undefined) return "null";
    if (typeof value === "string") return value === "" ? '""' : value;
    if (typeof value === "boolean" || typeof value === "number") return String(value);
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string") return value[0];
    if (Array.isArray(value) && value.length === 0) return "[]";
    return JSON.stringify(value);
}

function shorten(text: string): string {
    const single = text.replace(/\s+/g, " ").trim();
    return single.length > MAX_CELL ? `${single.slice(0, MAX_CELL - 1)}…` : single;
}

export function caseRows(before: CheckOutput | undefined, after: CheckOutput | undefined): CaseRow[] {
    const labels: string[] = [];
    for (const item of [...(before?.cases ?? []), ...(after?.cases ?? [])]) if (!labels.includes(item.label)) labels.push(item.label);
    return labels.map((label) => {
        const b = formatValue(before?.cases.find((item) => item.label === label));
        const a = formatValue(after?.cases.find((item) => item.label === label));
        return { label, before: b, after: a, changed: b !== a };
    });
}

// Text for the terminal and for the model.
export function formatComparison(result: ComparisonResult): string {
    const lines = [`WordPress ${result.wp}, PHP ${result.php}${result.multisite ? ", multisite" : ""}`];
    lines.push("Patch:", ...result.patch.files.map((file) => `  ${file.status} ${file.file}${file.reason ? ` (${file.reason})` : ""}`));
    if (result.problem) {
        lines.push(`Problem: ${result.problem}`);
        return lines.join("\n");
    }
    for (const [name, run] of [["without the patch", result.before], ["with the patch", result.after]] as const) {
        if (run?.error) lines.push(`Run ${name} failed: ${run.error}${run.log ? `\n${run.log}` : ""}`);
        if (run?.output?.crash) lines.push(`Check ${name} stopped early: ${run.output.crash}`);
        const warnings = run?.output?.warnings ?? [];
        if (warnings.length) {
            lines.push(`PHP warnings ${name}:`);
            for (const w of warnings.slice(0, 8)) lines.push(`  ${w.level}: ${w.message}${w.file ? ` (${w.file}:${w.line})` : ""}`);
        }
        if (run?.output?.output?.trim()) lines.push(`Output ${name} (first 300 characters): ${run.output.output.trim().slice(0, 300)}`);
    }
    const rows = caseRows(result.before.output, result.after?.output);
    if (!rows.length) lines.push("The check recorded no cases.");
    for (const row of rows) {
        lines.push(`- ${row.label}`, `    without patch: ${shorten(row.before)}`, `    with patch:    ${shorten(row.after)}${row.changed ? "" : "   (same)"}`);
    }
    return lines.join("\n");
}

function code(text: string): string {
    // Trac renders `...` as monospace; a backtick inside would end it early.
    const clean = shorten(text).replace(/`/g, "'").replace(/\|\|/g, "| |");
    return `\`${clean}\``;
}

const SYMBOL: Record<CaseVerdict, string> = { fixed: "✅", unchanged: "✅", still_broken: "❌", regression: "❌" };
const WORDS: Record<CaseVerdict, string> = {
    fixed: "fixed by the patch",
    unchanged: "no change, as expected",
    still_broken: "not fixed by the patch",
    regression: "worked before the patch and doesn't with it",
};

export function testReport(input: ReportInput): string {
    const { result } = input;
    const rows = caseRows(result.before.output, result.after?.output);
    const php = result.before.output?.php ?? result.php;
    const lines: string[] = ["== Test Report", "=== Description", "This report validates whether the indicated patch works as expected.", ""];
    lines.push(`Patch tested: ${input.pr ? `https://github.com/WordPress/wordpress-develop/pull/${input.pr}` : "the attached patch"}`, "");
    lines.push("=== Environment", `- WordPress: ${result.wp}${result.multisite ? " (multisite, subdirectory)" : ""}`, `- PHP: ${php}`, "- Server: WordPress Playground CLI");
    const skipped = result.patch.files.filter((file) => file.status === "skipped").map((file) => file.file);
    if (skipped.length) lines.push(`- Applied the PR's source changes to the build; skipped ${skipped.join(", ")}`);
    lines.push("");

    if (input.steps?.length) {
        lines.push("=== Steps to Reproduce", ...input.steps.map((step, index) => `${index + 1}. ${step}`), "");
    }

    lines.push("=== Actual Results", "||= Case =||= Without the patch =||= With the patch =||");
    for (const row of rows) lines.push(`|| ${code(row.label)} || ${code(row.before)} || ${code(row.after)} ||`);
    lines.push("");

    const verdicts = input.verdicts ?? {};
    for (const row of rows) {
        const verdict = verdicts[row.label];
        if (!verdict) continue;
        lines.push(`- ${SYMBOL[verdict.verdict]} ${row.label}: ${verdict.note?.trim() || WORDS[verdict.verdict]}.`.replace(/\.\.$/, "."));
    }
    for (const run of [result.before, result.after]) {
        if (run?.output?.crash) lines.push(`- ⚠️ The check stopped early on one site: ${run.output.crash}`);
    }
    if (input.notes?.length) lines.push("", "=== Additional Notes", ...input.notes.map((note) => note.trim()));
    if (input.checkAuthor) {
        lines.push("", `Use of AI: the check was written and run with trac-tester (${input.checkAuthor}); I reviewed the results and this report before posting.`);
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
