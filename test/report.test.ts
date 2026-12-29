import assert from "node:assert/strict";
import { test } from "node:test";
import { lintCheck } from "../src/check.ts";
import type { ComparisonResult } from "../src/harness.ts";
import { caseRows, formatValue, testReport } from "../src/report.ts";

const result: ComparisonResult = {
    wp: "7.3-alpha-66158",
    php: "8.3",
    multisite: false,
    patch: { ok: true, files: [{ file: "src/wp-includes/x.php", status: "applied" }, { file: "tests/phpunit/tests/x.php", status: "skipped", reason: "test file" }] },
    before: { durationMs: 1, output: { cases: [{ label: "a`b", value: "old" }, { label: "control", value: true }, { label: "crash", error: "TypeError: bad" }], warnings: [], php: "8.3.37" } },
    after: { durationMs: 1, output: { cases: [{ label: "a`b", value: "new" }, { label: "control", value: true }, { label: "crash", value: ["only"] }], warnings: [] } },
};

test("formats recorded values for the table", () => {
    assert.equal(formatValue({ label: "x", value: ["one"] }), "one");
    assert.equal(formatValue({ label: "x", value: [] }), "[]");
    assert.equal(formatValue({ label: "x", value: "" }), '""');
    assert.equal(formatValue({ label: "x", error: "TypeError: no" }), "error: TypeError: no");
    assert.equal(formatValue(undefined), "(not run)");
    assert.equal(formatValue({ label: "x", value: { a: 1 } }), '{"a":1}');
});

test("pairs cases by label and marks what changed", () => {
    const rows = caseRows(result.before.output, result.after?.output);
    assert.deepEqual(rows.map((r) => [r.label, r.changed]), [["a`b", true], ["control", false], ["crash", true]]);
});

test("builds the Trac report from recorded values, with verdicts and the disclosure", () => {
    const report = testReport({
        ticket: { id: 1 },
        pr: 42,
        result,
        verdicts: { "a`b": { verdict: "fixed" }, control: { verdict: "unchanged" }, crash: { verdict: "fixed", note: "no TypeError with the patch" } },
        notes: ["A note."],
        checkAuthor: "ollama:qwen3:8b",
    });
    assert.match(report, /^== Test Report/);
    assert.match(report, /pull\/42/);
    assert.match(report, /- PHP: 8\.3\.37/);
    assert.match(report, /skipped tests\/phpunit\/tests\/x\.php/);
    assert.match(report, /\|\| `a'b` \|\| `old` \|\| `new` \|\|/);
    assert.match(report, /- ✅ control: no change, as expected\./);
    assert.match(report, /- ✅ crash: no TypeError with the patch\./);
    assert.match(report, /=== Additional Notes\nA note\./);
    assert.match(report, /Use of AI: .*ollama:qwen3:8b/);
});

test("a check must record cases and test behavior", () => {
    assert.match(lintCheck("<?php echo 1;") ?? "", /never calls tt_case/);
    assert.match(lintCheck("tt_case('x', fn() => $GLOBALS['wp_version']);") ?? "", /version/);
    assert.match(lintCheck("tt_case('x', fn() => file_get_contents( ABSPATH . 'wp-includes/x.php' ));") ?? "", /core files/);
    assert.equal(lintCheck("tt_case('x', fn() => make_clickable('www.example.com'));"), null);
});
