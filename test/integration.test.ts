// Runs the real harness (Playground, trunk download, patch) with a scripted model.
// Slow and needs the network once for trunk: TT_INTEGRATION=1 npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { testPatch } from "../src/agent.ts";
import type { ChatReply, Provider, ToolCall } from "../src/providers.ts";
import { testReport } from "../src/report.ts";

const fixture = join(import.meta.dirname, "..", "fixtures", "67243");

test("agent loop on the real harness produces a report with verdicts", { skip: !process.env.TT_INTEGRATION, timeout: 600_000 }, async () => {
    const check = readFileSync(join(fixture, "check.php"), "utf8");
    const verdict = (label: string, v: string) => ({ case: label, verdict: v });
    const turns: ToolCall[][] = [
        [{ id: "1", name: "run_check", input: { check } }],
        [
            {
                id: "2",
                name: "submit",
                input: {
                    verdicts: [
                        verdict("www.wikipedia.org/wiki/PHP_(language)", "fixed"),
                        verdict("www.example.com/file(1).pdf", "fixed"),
                        verdict("www.example.com/it's-here", "fixed"),
                        verdict("www.example.com/(a))", "fixed"),
                        verdict("www.example.com's site", "unchanged"),
                        verdict("(see www.example.com/page)", "unchanged"),
                    ],
                },
            },
        ],
    ];
    let turn = 0;
    const provider: Provider = { label: "scripted", chat: async (): Promise<ChatReply> => ({ text: "", toolCalls: turns[turn++] ?? [], usage: { input: 0, output: 0 } }) };
    const result = await testPatch("task", { provider, diff: readFileSync(join(fixture, "pr.diff"), "utf8"), wp: "trunk" });
    assert.equal(result.stoppedBy, "submitted");
    const last = result.state.lastRun;
    assert.ok(last);
    const report = testReport({ ticket: { id: 67243 }, pr: 17165, result: last.result, verdicts: result.state.submitted?.verdicts });
    assert.match(report, /\|\| `www\.example\.com\/file\(1\)\.pdf` \|\| `http:\/\/www\.example\.com\/file` \|\| `http:\/\/www\.example\.com\/file\(1\)\.pdf` \|\|/);
    assert.match(report, /- ✅ www\.example\.com's site: no change, as expected\./);
});
