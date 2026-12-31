// Measures agent mode on the reference tickets in fixtures/. For each ticket the model gets
// the ticket and the PR (never the reference check), writes its own check and submits
// verdicts. Scored per ticket:
//   - completed: at least one check ran on both sites and verdicts were submitted
//   - reproduced: at least one case is "fixed" (wrong without the patch, right with it)
//   - gap found: for tickets where testing by hand found a problem with the patch
//     (#61889 regression, #67245 block titles left out), the model reported a case as
//     "still_broken" or "regression"
//
//   node evals/agent.ts --model ollama:qwen3:8b [--think] [--max-runs 6] [--max-minutes 20] [--resume] [67245 ...]
//
// --max-minutes limits each ticket (a local model on CPU can take minutes per step).
// Results are saved after every ticket; --resume skips the tickets already finished.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { taskMessage, testPatch } from "../src/agent.ts";
import { claudeProvider, ollamaProvider } from "../src/providers.ts";
import { testReport } from "../src/report.ts";

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        model: { type: "string", default: "ollama:qwen3:8b" },
        think: { type: "boolean", default: false },
        "max-runs": { type: "string", default: "6" },
        "max-minutes": { type: "string", default: "20" },
        resume: { type: "boolean", default: false },
    },
});
const [kind, ...rest] = values.model.split(":");
const provider = kind === "claude" ? claudeProvider(rest.join(":")) : ollamaProvider(rest.join(":"), { think: values.think });
const KNOWN_GAPS = new Set(["61889", "67245"]);

const root = join(import.meta.dirname, "..", "fixtures");
const tickets = readdirSync(root).filter((name) => /^\d+$/.test(name) && (!positionals.length || positionals.includes(name))).sort();
const outDir = join(import.meta.dirname, "results", `${provider.label.replace(/[^\w.-]+/g, "_")}`);
mkdirSync(outDir, { recursive: true });

// One JSON line per finished ticket, written as it finishes, so a stopped run keeps its results.
// With --resume, tickets already in this file are skipped, except ones that failed on a model error
// (for example, Ollama not running), which run again.
const progressFile = join(outDir, "progress.jsonl");
interface Row { id: string; line: string; ok: boolean; fixed: boolean; gap: boolean; stoppedBy: string }
const previous: Row[] = values.resume && existsSync(progressFile)
    ? readFileSync(progressFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row).filter((row) => tickets.includes(row.id) && row.stoppedBy !== "provider_error")
    : [];
if (!values.resume) writeFileSync(progressFile, "");
const done = new Map(previous.map((row) => [row.id, row]));
const rows: Row[] = tickets.flatMap((id) => (done.has(id) ? [done.get(id) as Row] : []));
for (const row of rows) console.log(`${row.line} (from earlier run)`);

const writeSummary = () => {
    const finished = rows.length;
    const summary = [
        `Model: ${provider.label}`,
        `Tickets finished: ${finished}/${tickets.length}`,
        `Completed: ${rows.filter((r) => r.ok).length}/${finished}`,
        `Reproduced (at least one "fixed" case): ${rows.filter((r) => r.ok && r.fixed).length}/${finished}`,
        `Known gaps found: ${rows.filter((r) => KNOWN_GAPS.has(r.id) && r.gap).length}/${rows.filter((r) => KNOWN_GAPS.has(r.id)).length}`,
    ];
    writeFileSync(join(outDir, "summary.txt"), `${[...summary, "", ...rows.map((r) => r.line)].join("\n")}\n`);
    return summary;
};

for (const id of tickets) {
    if (done.has(id)) continue;
    const meta = JSON.parse(readFileSync(join(root, id, "ticket.json"), "utf8"));
    const diff = readFileSync(join(root, id, "pr.diff"), "utf8");
    const started = Date.now();
    const result = await testPatch(taskMessage({ id: meta.ticket, summary: meta.summary, description: meta.description, component: meta.component }, meta.pr, diff, "trunk"), {
        provider,
        diff,
        wp: "trunk",
        maxRuns: Number(values["max-runs"]),
        maxMinutes: Number(values["max-minutes"]),
    });
    const minutes = (Date.now() - started) / 60000;
    const verdicts = Object.values(result.state.submitted?.verdicts ?? {}).map((v) => v.verdict);
    const ok = Boolean(result.state.submitted);
    const fixed = verdicts.includes("fixed");
    const gap = verdicts.includes("still_broken") || verdicts.includes("regression");
    const last = result.state.lastRun;
    if (last) {
        writeFileSync(join(outDir, `${id}.check.php`), `${last.request.check.trim()}\n`);
        writeFileSync(join(outDir, `${id}.report.txt`), testReport({ ticket: { id: meta.ticket }, pr: meta.pr, result: last.result, verdicts: result.state.submitted?.verdicts, notes: result.state.submitted?.notes, checkAuthor: provider.label }));
    }
    const line = `#${id}: ${result.stoppedBy}, ${result.state.runs} runs, ${minutes.toFixed(1)} min, verdicts: ${verdicts.join(" ") || "none"}${KNOWN_GAPS.has(id) ? `, gap ${gap ? "found" : "missed"}` : ""}`;
    console.log(line);
    const row: Row = { id, line, ok, fixed, gap, stoppedBy: result.stoppedBy };
    rows.push(row);
    appendFileSync(progressFile, `${JSON.stringify(row)}\n`);
    writeSummary();
}
console.log(`\n${writeSummary().join("\n")}`);
