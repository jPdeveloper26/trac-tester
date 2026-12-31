import assert from "node:assert/strict";
import { test } from "node:test";
import { taskMessage, testPatch } from "../src/agent.ts";
import type { CheckRequest, ComparisonResult } from "../src/harness.ts";
import type { ChatReply, Provider, ToolCall } from "../src/providers.ts";
import { createToolHandler } from "../src/tools.ts";

const CHECK = "<?php tt_case('input', function () { return make_clickable('x'); });";

// A fake harness: the patch changes "input" and leaves "control" alone.
async function fakeRun(request: CheckRequest): Promise<ComparisonResult> {
    const cases = (value: string) => [{ label: "input", value }, ...(request.check.includes("control") ? [{ label: "control", value: "same" }] : [])];
    return {
        wp: "7.3-alpha-1",
        php: "8.3",
        multisite: Boolean(request.multisite),
        patch: { ok: true, files: [{ file: "src/wp-includes/formatting.php", status: "applied" }] },
        before: { durationMs: 1, output: { cases: cases("broken"), warnings: [] } },
        after: { durationMs: 1, output: { cases: cases("fixed"), warnings: [] } },
    };
}

function scripted(turns: ToolCall[][]): Provider {
    let turn = 0;
    return {
        label: "fake",
        async chat(): Promise<ChatReply> {
            const toolCalls = turns[turn++] ?? [];
            return { text: "", toolCalls, usage: { input: 10, output: 5 } };
        },
    };
}

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-${Math.random()}`, name, input });

test("runs a check, then submits verdicts that match the results", async () => {
    const check = `${CHECK}\ntt_case('control', fn() => 'same');`;
    const provider = scripted([
        [call("run_check", { check })],
        [call("submit", { verdicts: [{ case: "input", verdict: "fixed" }, { case: "control", verdict: "unchanged" }], notes: ["n"] })],
    ]);
    const result = await testPatch("task", { provider, diff: "diff", wp: "trunk", run: fakeRun });
    assert.equal(result.stoppedBy, "submitted");
    assert.equal(result.state.runs, 1);
    assert.equal(result.state.submitted?.verdicts.input?.verdict, "fixed");
    assert.deepEqual(result.state.submitted?.notes, ["n"]);
    assert.equal(result.usage.input, 20);
});

test("refuses verdicts that contradict the recorded results", async () => {
    const tools = createToolHandler({ diff: "d", wp: "trunk", run: fakeRun });
    assert.match((await tools.handle("submit", { verdicts: [] })).text, /Run a check/);
    await tools.handle("run_check", { check: `${CHECK} /* control */ tt_case('control', fn() => 1);` });
    const wrong = await tools.handle("submit", { verdicts: [{ case: "input", verdict: "unchanged" }, { case: "control", verdict: "fixed" }] });
    assert.equal(wrong.isError, true);
    assert.match(wrong.text, /"input" is "unchanged", but the result differs/);
    assert.match(wrong.text, /"control" is "fixed", but the result is the same/);
    const missing = await tools.handle("submit", { verdicts: [{ case: "input", verdict: "fixed" }] });
    assert.match(missing.text, /No verdict for: "control"/);
    const unknown = await tools.handle("submit", { verdicts: [{ case: "nope", verdict: "fixed" }] });
    assert.match(unknown.text, /no case "nope"/);
});

test("refuses an identical check and stops after three refusals in a row", async () => {
    const provider = scripted([[call("run_check", { check: CHECK })], ...Array.from({ length: 5 }, () => [call("run_check", { check: `  ${CHECK}  ` })])]);
    const result = await testPatch("task", { provider, diff: "d", wp: "trunk", run: fakeRun });
    assert.equal(result.stoppedBy, "stuck");
    assert.equal(result.state.runs, 1);
    assert.equal(result.state.repeatsRefused, 3);
});

test("stops starting new steps once the time limit has passed", async () => {
    let clock = 0;
    const provider: Provider = {
        label: "slow",
        async chat(): Promise<ChatReply> {
            clock += 6 * 60_000; // each model step takes six minutes
            return { text: "", toolCalls: [call("run_check", { check: `${CHECK} // ${clock}` })], usage: { input: 1, output: 1 } };
        },
    };
    const result = await testPatch("task", { provider, diff: "d", wp: "trunk", run: fakeRun, maxRuns: 99, maxMinutes: 10, now: () => clock });
    assert.equal(result.stoppedBy, "time_limit");
    assert.equal(result.steps, 2);
    assert.equal(result.state.runs, 2);
});

test("enforces the run limit", async () => {
    const tools = createToolHandler({ diff: "d", wp: "trunk", run: fakeRun, maxRuns: 1 });
    await tools.handle("run_check", { check: CHECK });
    const second = await tools.handle("run_check", { check: `${CHECK} // v2` });
    assert.match(second.text, /No runs left/);
});

test("a model that stops calling tools gives up", async () => {
    const result = await testPatch("task", { provider: scripted([[]]), diff: "d", wp: "trunk", run: fakeRun });
    assert.equal(result.stoppedBy, "gave_up");
});

test("the task gives the model the ticket and the diff", () => {
    const text = taskMessage({ id: 5, summary: "S", description: "D", component: "C" }, 9, "diff --git a/x b/x", "trunk");
    assert.match(text, /^Ticket #5: S/);
    assert.match(text, /Pull request #9/);
    assert.match(text, /```diff\ndiff --git a\/x b\/x\n```/);
});
