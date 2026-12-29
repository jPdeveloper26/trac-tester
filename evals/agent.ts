// Measures agent mode on the reference tickets in fixtures/. For each ticket the model gets
// the ticket and the PR (never the reference check), writes its own check and submits
// verdicts. Scored per ticket:
//   - completed: at least one check ran on both sites and verdicts were submitted
//   - reproduced: at least one case is "fixed" (wrong without the patch, right with it)
//   - gap found: for tickets where testing by hand found a problem with the patch
//     (#61889 regression, #67245 block titles left out), the model reported a case as
//     "still_broken" or "regression"
//
//   node evals/agent.ts --model ollama:qwen3:8b [--think] [--max-runs 6] [67245 ...]

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { taskMessage, testPatch } from "../src/agent.ts";
import { claudeProvider, ollamaProvider } from "../src/providers.ts";
import { testReport } from "../src/report.ts";

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { model: { type: "string", default: "ollama:qwen3:8b" }, think: { type: "boolean", default: false }, "max-runs": { type: "string", default: "6" } },
});
const [kind, ...rest] = values.model.split(":");
const provider = kind === "claude" ? claudeProvider(rest.join(":")) : ollamaProvider(rest.join(":"), { think: values.think });
const KNOWN_GAPS = new Set(["61889", "67245"]);

const root = join(import.meta.dirname, "..", "fixtures");
const tickets = readdirSync(root).filter((name) => /^\d+$/.test(name) && (!positionals.length || positionals.includes(name))).sort();
const outDir = join(import.meta.dirname, "results", `${provider.label.replace(/[^\w.-]+/g, "_")}`);
mkdirSync(outDir, { recursive: true });

const rows: string[] = [];
let completed = 0;
let reproduced = 0;
let gaps = 0;
for (const id of tickets) {
    const meta = JSON.parse(readFileSync(join(root, id, "ticket.json"), "utf8"));
    const diff = readFileSync(join(root, id, "pr.diff"), "utf8");
    const started = Date.now();
    const result = await testPatch(taskMessage({ id: meta.ticket, summary: meta.summary, description: meta.description, component: meta.component }, meta.pr, diff, "trunk"), {
        provider,
        diff,
        wp: "trunk",
        maxRuns: Number(values["max-runs"]),
    });
    const minutes = (Date.now() - started) / 60000;
    const verdicts = Object.values(result.state.submitted?.verdicts ?? {}).map((v) => v.verdict);
    const ok = Boolean(result.state.submitted);
    const fixed = verdicts.includes("fixed");
    const gap = verdicts.includes("still_broken") || verdicts.includes("regression");
    if (ok) completed++;
    if (ok && fixed) reproduced++;
    if (KNOWN_GAPS.has(id) && gap) gaps++;
    const last = result.state.lastRun;
    if (last) {
        writeFileSync(join(outDir, `${id}.check.php`), `${last.request.check.trim()}\n`);
        writeFileSync(join(outDir, `${id}.report.txt`), testReport({ ticket: { id: meta.ticket }, pr: meta.pr, result: last.result, verdicts: result.state.submitted?.verdicts, notes: result.state.submitted?.notes, checkAuthor: provider.label }));
    }
    const line = `#${id}: ${result.stoppedBy}, ${result.state.runs} runs, ${minutes.toFixed(1)} min, verdicts: ${verdicts.join(" ") || "none"}${KNOWN_GAPS.has(id) ? `, gap ${gap ? "found" : "missed"}` : ""}`;
    console.log(line);
    rows.push(line);
}
const summary = [
    `Model: ${provider.label}`,
    `Completed: ${completed}/${tickets.length}`,
    `Reproduced (at least one "fixed" case): ${reproduced}/${tickets.length}`,
    `Known gaps found: ${gaps}/${tickets.filter((id) => KNOWN_GAPS.has(id)).length}`,
];
console.log(`\n${summary.join("\n")}`);
writeFileSync(join(outDir, "summary.txt"), `${[...summary, "", ...rows].join("\n")}\n`);
