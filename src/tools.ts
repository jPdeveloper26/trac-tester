import { readCoreFile, searchCore } from "./core-source.ts";
import { type CheckRequest, type ComparisonResult, compare, type RunOptions } from "./harness.ts";
import type { ToolSpec } from "./providers.ts";
import { type CaseVerdict, caseRows, formatComparison } from "./report.ts";

export const TOOLS: ToolSpec[] = [
    {
        name: "run_check",
        description: "Run a check on WordPress without the patch and with it. Returns each case's result on both sites, plus PHP warnings and errors.",
        inputSchema: {
            type: "object",
            properties: {
                check: { type: "string", description: "PHP that records cases with tt_case( 'label', function () { return $value; } )." },
                multisite: { type: "boolean", description: "Run on a subdirectory multisite network. Only for multisite tickets." },
            },
            required: ["check"],
        },
    },
    {
        name: "read_core_file",
        description: "Read lines of a file in the WordPress build without the patch, such as wp-includes/formatting.php.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string" },
                start_line: { type: "number" },
                end_line: { type: "number" },
            },
            required: ["path"],
        },
    },
    {
        name: "search_core",
        description: "Search PHP files in the WordPress build without the patch for a piece of text. Returns up to 40 matching lines.",
        inputSchema: {
            type: "object",
            properties: {
                text: { type: "string" },
                path: { type: "string", description: "Optional folder or file to search in, such as wp-includes." },
            },
            required: ["text"],
        },
    },
    {
        name: "submit",
        description: "Submit verdicts for the cases of your last run_check. Ends the task.",
        inputSchema: {
            type: "object",
            properties: {
                verdicts: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            case: { type: "string", description: "The case label, exactly as in the results." },
                            verdict: { type: "string", enum: ["fixed", "unchanged", "still_broken", "regression"] },
                            note: { type: "string" },
                        },
                        required: ["case", "verdict"],
                    },
                },
                steps: { type: "array", items: { type: "string" }, description: "Optional: what the check does, as short steps for the report." },
                notes: { type: "array", items: { type: "string" }, description: "Optional notes for reviewers." },
            },
            required: ["verdicts"],
        },
    },
];

export interface Submission {
    verdicts: Record<string, { verdict: CaseVerdict; note?: string }>;
    steps: string[];
    notes: string[];
}

export interface ToolState {
    runs: number;
    lastRun?: { request: CheckRequest; result: ComparisonResult };
    submitted?: Submission;
    repeatsRefused: number;
}

export type Runner = (request: CheckRequest, options?: RunOptions) => Promise<ComparisonResult>;

export interface ToolContext {
    diff: string;
    wp: string;
    php?: string;
    maxRuns?: number;
    run?: Runner;
    runOptions?: RunOptions;
}

const VERDICTS: CaseVerdict[] = ["fixed", "unchanged", "still_broken", "regression"];

function normalizeCode(code: string): string {
    return code.replace(/\s+/g, " ").trim();
}

export function createToolHandler(context: ToolContext) {
    const state: ToolState = { runs: 0, repeatsRefused: 0 };
    const maxRuns = context.maxRuns ?? 8;
    const run = context.run ?? compare;
    const tried = new Set<string>();

    async function handle(name: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
        try {
            switch (name) {
                case "run_check": {
                    const check = typeof input.check === "string" ? input.check : "";
                    const multisite = input.multisite === true;
                    const key = `${multisite}:${normalizeCode(check)}`;
                    if (tried.has(key)) {
                        state.repeatsRefused++;
                        return { text: "Not run: this exact check already ran, and running it again gives the same result. Change the check or submit.", isError: true };
                    }
                    if (state.runs >= maxRuns) return { text: `No runs left (limit ${maxRuns}). Submit verdicts for your last run.`, isError: true };
                    tried.add(key);
                    state.runs++;
                    const request: CheckRequest = { check, diff: context.diff, wp: context.wp, php: context.php, multisite };
                    const result = await run(request, context.runOptions);
                    const usable = !result.problem && result.before.output && result.after?.output;
                    if (usable) state.lastRun = { request, result };
                    return { text: `Run ${state.runs} of ${maxRuns}.\n${formatComparison(result)}`, isError: !usable };
                }
                case "read_core_file":
                    return { text: await readCoreFile(context.wp, String(input.path ?? ""), Number(input.start_line ?? 1), input.end_line != null ? Number(input.end_line) : undefined), isError: false };
                case "search_core":
                    return { text: await searchCore(context.wp, String(input.text ?? input.pattern ?? ""), String(input.path ?? "")), isError: false };
                case "submit":
                    return submit(input);
                default:
                    return { text: `Unknown tool ${name}.`, isError: true };
            }
        } catch (error) {
            return { text: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true };
        }
    }

    function submit(input: Record<string, unknown>): { text: string; isError: boolean } {
        if (!state.lastRun) return { text: "Run a check that completes on both sites before submitting.", isError: true };
        const rows = caseRows(state.lastRun.result.before.output, state.lastRun.result.after?.output);
        const list = Array.isArray(input.verdicts) ? (input.verdicts as Array<Record<string, unknown>>) : [];
        const verdicts: Submission["verdicts"] = {};
        const problems: string[] = [];
        for (const item of list) {
            const label = String(item.case ?? "");
            const verdict = String(item.verdict ?? "") as CaseVerdict;
            const row = rows.find((r) => r.label === label);
            if (!row) {
                problems.push(`There is no case "${label}" in the last run.`);
                continue;
            }
            if (!VERDICTS.includes(verdict)) {
                problems.push(`"${label}": the verdict must be one of ${VERDICTS.join(", ")}.`);
                continue;
            }
            // The verdict has to agree with the recorded results.
            if ((verdict === "fixed" || verdict === "regression") && !row.changed) {
                problems.push(`"${label}" is "${verdict}", but the result is the same with and without the patch (${row.before}).`);
                continue;
            }
            if (verdict === "unchanged" && row.changed) {
                problems.push(`"${label}" is "unchanged", but the result differs: ${row.before} without the patch, ${row.after} with it.`);
                continue;
            }
            verdicts[label] = { verdict, ...(typeof item.note === "string" && item.note.trim() ? { note: item.note.trim() } : {}) };
        }
        const missing = rows.filter((row) => !verdicts[row.label] && !problems.some((p) => p.includes(`"${row.label}"`))).map((row) => row.label);
        if (missing.length) problems.push(`No verdict for: ${missing.map((m) => `"${m}"`).join(", ")}.`);
        if (problems.length) return { text: `Not submitted:\n${problems.join("\n")}`, isError: true };

        const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : []);
        state.submitted = { verdicts, steps: strings(input.steps), notes: strings(input.notes) };
        return { text: "Submitted.", isError: false };
    }

    return { handle, state };
}
