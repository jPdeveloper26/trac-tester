import type { RunOptions } from "./harness.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import type { ChatMessage, Provider } from "./providers.ts";
import type { Ticket } from "./trac.ts";
import { createToolHandler, type Runner, type ToolState, TOOLS } from "./tools.ts";

export interface AgentOptions {
    provider: Provider;
    diff: string;
    wp: string;
    php?: string;
    maxSteps?: number;
    maxRuns?: number;
    maxInputTokens?: number;
    /** Stop starting new model steps after this many minutes. A step already running finishes first. */
    maxMinutes?: number;
    now?: () => number;
    run?: Runner;
    runOptions?: RunOptions;
    onEvent?: (event: AgentEvent) => void;
}

export type AgentEvent =
    | { type: "text"; text: string }
    | { type: "tool"; name: string; input: Record<string, unknown>; result: string; isError: boolean };

export interface AgentResult {
    state: ToolState;
    finalText: string;
    steps: number;
    stoppedBy: "submitted" | "gave_up" | "stuck" | "max_steps" | "token_budget" | "time_limit" | "provider_error";
    usage: { input: number; output: number };
    transcript: ChatMessage[];
}

const MAX_DIFF_CHARS = 20_000;

export function taskMessage(ticket: Pick<Ticket, "id" | "summary" | "description" | "component">, pr: number | undefined, diff: string, wp: string): string {
    const shownDiff = diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n[diff cut off after ${MAX_DIFF_CHARS} characters]` : diff;
    return [
        `Ticket #${ticket.id}: ${ticket.summary}`,
        ticket.component ? `Component: ${ticket.component}` : "",
        "",
        ticket.description.trim(),
        "",
        `Pull request${pr ? ` #${pr}` : ""} (the patch under test). Test files in it are not applied; WordPress ${wp} is the build.`,
        "```diff",
        shownDiff.trim(),
        "```",
    ]
        .filter((line, index) => line !== "" || index > 1)
        .join("\n");
}

export async function testPatch(task: string, options: AgentOptions): Promise<AgentResult> {
    const maxSteps = options.maxSteps ?? 30;
    const maxInputTokens = options.maxInputTokens ?? 600_000;
    const tools = createToolHandler({ diff: options.diff, wp: options.wp, php: options.php, maxRuns: options.maxRuns, run: options.run, runOptions: options.runOptions });
    const usage = { input: 0, output: 0 };
    const messages: ChatMessage[] = [{ role: "user", text: task }];
    let finalText = "";
    let refusedInARow = 0;
    const now = options.now ?? Date.now;
    const deadline = options.maxMinutes ? now() + options.maxMinutes * 60_000 : Infinity;

    const done = (stoppedBy: AgentResult["stoppedBy"], steps: number): AgentResult => ({ state: tools.state, finalText, steps, stoppedBy, usage, transcript: messages });

    for (let step = 1; step <= maxSteps; step++) {
        if (now() >= deadline) return done("time_limit", step - 1);
        let reply;
        try {
            reply = await options.provider.chat(SYSTEM_PROMPT, messages, TOOLS);
        } catch (error) {
            finalText = `Model error: ${error instanceof Error ? error.message : String(error)}`;
            return done("provider_error", step);
        }
        usage.input += reply.usage.input;
        usage.output += reply.usage.output;
        if (reply.text) {
            finalText = reply.text;
            options.onEvent?.({ type: "text", text: reply.text });
        }
        messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls });
        if (!reply.toolCalls.length) return done("gave_up", step);

        const results = [];
        for (const call of reply.toolCalls) {
            const before = tools.state.repeatsRefused;
            const result = await tools.handle(call.name, call.input);
            refusedInARow = tools.state.repeatsRefused > before ? refusedInARow + 1 : call.name === "run_check" ? 0 : refusedInARow;
            options.onEvent?.({ type: "tool", name: call.name, input: call.input, result: result.text, isError: result.isError });
            results.push({ id: call.id, name: call.name, ...result });
            if (tools.state.submitted) break;
        }
        messages.push({ role: "tool", results });

        if (tools.state.submitted) return done("submitted", step);
        if (refusedInARow >= 3) return done("stuck", step);
        if (usage.input > maxInputTokens) return done("token_budget", step);
    }
    return done("max_steps", maxSteps);
}
