// Runs every reference check in fixtures/ on trunk, without and with its pull request,
// and compares each case with the recorded expected values. The tickets are ones whose
// patches were tested by hand, so this checks the whole harness: downloading trunk,
// applying the PR, Multisite setup, running the check and reading the results.
//
//   npm run check                 compare every fixture
//   npm run check -- 67245        just one
//   npm run check -- --record     write expected.json from this run (review the diff!)

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compare } from "../src/harness.ts";
import { caseRows } from "../src/report.ts";

const root = join(import.meta.dirname, "..", "fixtures");
const args = process.argv.slice(2);
const record = args.includes("--record");
const only = args.filter((arg) => /^\d+$/.test(arg));
const tickets = readdirSync(root).filter((name) => /^\d+$/.test(name) && (!only.length || only.includes(name))).sort();

let failures = 0;
for (const id of tickets) {
    const dir = join(root, id);
    const meta = JSON.parse(readFileSync(join(dir, "ticket.json"), "utf8")) as { pr: number; multisite?: boolean; summary: string };
    const result = await compare({
        check: readFileSync(join(dir, "check.php"), "utf8"),
        diff: readFileSync(join(dir, "pr.diff"), "utf8"),
        wp: "trunk",
        multisite: meta.multisite,
    });
    const rows = caseRows(result.before.output, result.after?.output);
    const actual = Object.fromEntries(rows.map((row) => [row.label, { before: row.before, after: row.after }]));
    const problems: string[] = [];
    if (result.problem) problems.push(result.problem);
    for (const run of [result.before, result.after]) {
        if (run?.error) problems.push(run.error);
        if (run?.output?.crash) problems.push(`check stopped early: ${run.output.crash}`);
    }

    const expectedFile = join(dir, "expected.json");
    if (record) {
        writeFileSync(expectedFile, `${JSON.stringify(actual, null, 2)}\n`);
    } else if (!existsSync(expectedFile)) {
        problems.push("no expected.json (run with --record)");
    } else {
        const expected = JSON.parse(readFileSync(expectedFile, "utf8")) as Record<string, { before: string; after: string }>;
        for (const [label, want] of Object.entries(expected)) {
            const got = actual[label];
            if (!got) problems.push(`case "${label}" was not recorded`);
            else {
                if (got.before !== want.before) problems.push(`"${label}" without the patch: expected ${want.before}, got ${got.before}`);
                if (got.after !== want.after) problems.push(`"${label}" with the patch: expected ${want.after}, got ${got.after}`);
            }
        }
    }

    const changed = rows.filter((row) => row.changed).length;
    console.log(`${problems.length ? "FAIL" : record ? "SAVED" : "PASS"}  #${id} (PR ${meta.pr}, WordPress ${result.wp}): ${rows.length} cases, ${changed} changed by the patch`);
    for (const problem of problems) console.log(`      ${problem}`);
    if (problems.length) failures++;
}
console.log(`\n${tickets.length - failures}/${tickets.length} passed`);
process.exitCode = failures ? 1 : 0;
