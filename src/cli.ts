#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { taskMessage, testPatch } from "./agent.ts";
import { compare } from "./harness.ts";
import { claudeProvider, ollamaProvider, type Provider } from "./providers.ts";
import { formatComparison, testReport } from "./report.ts";
import { fetchPullRequestDiff, fetchTicket, type Ticket } from "./trac.ts";
import { normalizeVersion } from "./wordpress.ts";

const HELP = `trac-tester: test a WordPress core patch from a Trac ticket in WordPress Playground,
without the patch and with it, and draft the Trac test report.

Usage:
  trac-tester <ticket> [options]
  trac-tester --fixture fixtures/67243 [options]     offline, from a saved ticket

With --check, your check runs on both sites and the report gets the results table.
Without it, a model writes the check, runs it, and adds a verdict for each case.

Options:
  --check <file>      PHP that records cases with tt_case( 'label', function () { ... } )
  --pr <number>       the pull request to test (default: the latest one on the ticket)
  --diff <file>       test a local diff instead of downloading the PR
  --wp <version>      trunk (default) or a release such as 7.0.1
  --php <version>     PHP version (default 8.3)
  --multisite         run on a subdirectory multisite network
  --model <name>      ollama:<model> (default ollama:qwen3:8b) or claude:<model>
  --think             let an Ollama model think before answering (slower)
  --max-runs <n>      how many checks the model may run (default 8)
  --out <dir>         where to save the report and results (default reports/<ticket>)
  -h, --help

Nothing is posted anywhere: read the report, change what you need, and post it yourself.`;

function fail(message: string): never {
    console.error(message);
    process.exit(1);
}

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        check: { type: "string" },
        pr: { type: "string" },
        diff: { type: "string" },
        fixture: { type: "string" },
        wp: { type: "string", default: "trunk" },
        php: { type: "string", default: "8.3" },
        multisite: { type: "boolean", default: false },
        model: { type: "string", default: "ollama:qwen3:8b" },
        think: { type: "boolean", default: false },
        "max-runs": { type: "string", default: "8" },
        out: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
    },
});

if (values.help || (!positionals.length && !values.fixture)) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
}

function makeProvider(spec: string, think: boolean): Provider {
    const [kind, ...rest] = spec.split(":");
    const model = rest.join(":");
    if (!model) fail(`--model needs a model name, such as ollama:qwen3:8b or claude:claude-sonnet-4-5.`);
    if (kind === "ollama") return ollamaProvider(model, { think });
    if (kind === "claude") {
        if (!process.env.ANTHROPIC_API_KEY) fail("Set ANTHROPIC_API_KEY to use a Claude model (see .env.example).");
        return claudeProvider(model);
    }
    return fail(`Unknown model provider "${kind}". Use ollama:<model> or claude:<model>.`);
}

// The ticket, its PR number and diff, from Trac and GitHub or from a fixture folder.
let ticket: Pick<Ticket, "id" | "summary" | "description" | "component">;
let pr: number | undefined = values.pr ? Number(values.pr) : undefined;
let diff: string;
let multisite = values.multisite;
let check = values.check ? readFileSync(values.check, "utf8") : undefined;

if (values.fixture) {
    const dir = resolve(values.fixture);
    const meta = JSON.parse(readFileSync(join(dir, "ticket.json"), "utf8")) as { ticket: number; summary: string; description?: string; component?: string; pr: number; multisite?: boolean };
    ticket = { id: meta.ticket, summary: meta.summary, description: meta.description ?? "", component: meta.component ?? "" };
    pr ??= meta.pr;
    multisite ||= Boolean(meta.multisite);
    diff = readFileSync(values.diff ?? join(dir, "pr.diff"), "utf8");
    // A fixture's reference check is used only when asked for with --check.
} else {
    const id = Number(String(positionals[0]).replace(/^#/, ""));
    if (!Number.isInteger(id) || id <= 0) fail(`"${positionals[0]}" is not a ticket number.`);
    console.error(`Reading ticket #${id} from core Trac`);
    const fetched = await fetchTicket(id);
    ticket = fetched;
    if (values.diff) diff = readFileSync(values.diff, "utf8");
    else {
        pr ??= fetched.pullRequests.at(-1);
        if (!pr) fail(`Ticket #${id} links no pull request. Use --pr <number>, or --diff <file> for a patch attached to the ticket.`);
        if (fetched.pullRequests.length > 1 && !values.pr) console.error(`The ticket links PRs ${fetched.pullRequests.map((n) => `#${n}`).join(", ")}; testing the latest, #${pr}. Use --pr to choose.`);
        console.error(`Downloading PR #${pr}`);
        diff = await fetchPullRequestDiff(pr);
    }
}

const wp = normalizeVersion(values.wp);
const out = resolve(values.out ?? join("reports", String(ticket.id)));
mkdirSync(out, { recursive: true });
const log = (message: string) => console.error(message);
console.error(`#${ticket.id}: ${ticket.summary}`);

if (check) {
    const result = await compare({ check, diff, wp, php: values.php, multisite }, { log });
    console.log(formatComparison(result));
    writeFileSync(join(out, "results.json"), `${JSON.stringify(result, null, 2)}\n`);
    if (result.problem || !result.after?.output) {
        console.error(`\nNo report: ${result.problem ?? "a run did not finish"}. Results saved in ${join(out, "results.json")}.`);
        process.exit(1);
    }
    const report = testReport({ ticket, pr, result });
    writeFileSync(join(out, "report.txt"), report);
    console.log(`\nReport draft (results table only; add your conclusions): ${join(out, "report.txt")}`);
    process.exit(0);
}

const provider = makeProvider(values.model, values.think);
console.error(`Model: ${provider.label}. Each check takes about 20-60 seconds to run on both sites.`);
const started = Date.now();
const agent = await testPatch(taskMessage(ticket, pr, diff, wp), {
    provider,
    diff,
    wp,
    php: values.php,
    maxRuns: Number(values["max-runs"]),
    runOptions: { log },
    onEvent(event) {
        if (event.type === "text") console.error(`\n${event.text}\n`);
        else if (event.name === "run_check") console.error(`run_check${event.isError ? " (failed)" : ""}:\n${event.result}\n`);
        else console.error(`${event.name}${event.isError ? " (error)" : ""}: ${event.result.split("\n")[0]}`);
    },
});
const minutes = ((Date.now() - started) / 60000).toFixed(1);
writeFileSync(join(out, "transcript.json"), `${JSON.stringify(agent.transcript, null, 2)}\n`);

const last = agent.state.lastRun;
if (last) {
    writeFileSync(join(out, "check.php"), `${last.request.check.trim()}\n`);
    writeFileSync(join(out, "results.json"), `${JSON.stringify(last.result, null, 2)}\n`);
}
if (!last) fail(`\nNo check completed (${agent.stoppedBy} after ${agent.steps} steps, ${minutes} min). Transcript: ${join(out, "transcript.json")}`);

const submitted = agent.state.submitted;
const report = testReport({
    ticket,
    pr,
    result: last.result,
    verdicts: submitted?.verdicts,
    steps: submitted?.steps,
    notes: submitted?.notes,
    checkAuthor: provider.label,
});
writeFileSync(join(out, "report.txt"), report);
console.log(`\n${report}`);
console.log(
    `${submitted ? "Verdicts submitted" : `No verdicts (${agent.stoppedBy}); the report has the last results only`}. ` +
        `${agent.state.runs} run(s), ${agent.steps} steps, ${minutes} min, ${agent.usage.input} input / ${agent.usage.output} output tokens.\n` +
        `Saved in ${out}: report.txt, check.php, results.json, transcript.json. Check the results before you post anything.`,
);
if (!existsSync(join(out, "report.txt"))) process.exit(1);
