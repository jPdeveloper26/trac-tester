import Anthropic from "@anthropic-ai/sdk";
import { Agent, fetch as undiciFetch } from "undici";

// A small provider-neutral chat format, so the agent loop runs the same on Claude and on
// local models through Ollama.

export interface ToolSpec {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

export interface ToolCall {
    id: string;
    name: string;
    input: Record<string, unknown>;
}

export interface ToolResult {
    id: string;
    name: string;
    text: string;
    isError: boolean;
}

export type ChatMessage =
    | { role: "user"; text: string }
    | { role: "assistant"; text: string; toolCalls: ToolCall[] }
    | { role: "tool"; results: ToolResult[] };

export interface ChatReply {
    text: string;
    toolCalls: ToolCall[];
    usage: { input: number; output: number };
}

export interface Provider {
    label: string;
    chat(system: string, messages: ChatMessage[], tools: ToolSpec[]): Promise<ChatReply>;
}

type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

export function claudeProvider(model: string, client: MessagesClient = new Anthropic({ maxRetries: 3 })): Provider {
    return {
        label: `claude:${model}`,
        async chat(system, messages, tools) {
            const response = await client.messages.create({
                model,
                max_tokens: 4096,
                system,
                tools: tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
                })),
                messages: messages.map(toAnthropic),
            });
            return {
                text: response.content
                    .filter((block): block is Anthropic.TextBlock => block.type === "text")
                    .map((block) => block.text)
                    .join("\n")
                    .trim(),
                toolCalls: response.content
                    .filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use")
                    .map((block) => ({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> })),
                usage: { input: response.usage.input_tokens, output: response.usage.output_tokens },
            };
        },
    };
}

function toAnthropic(message: ChatMessage): Anthropic.MessageParam {
    if (message.role === "user") return { role: "user", content: message.text };
    if (message.role === "assistant") {
        const content: Anthropic.ContentBlockParam[] = [];
        if (message.text) content.push({ type: "text", text: message.text });
        for (const call of message.toolCalls) content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
        return { role: "assistant", content };
    }
    return {
        role: "user",
        content: message.results.map((result) => ({
            type: "tool_result" as const,
            tool_use_id: result.id,
            content: result.text,
            is_error: result.isError,
        })),
    };
}

export interface OllamaOptions {
    host?: string;
    numCtx?: number;
    think?: boolean;
    fetchImpl?: typeof fetch;
}

// Local models on CPU can take more than five minutes for one long turn, which is
// longer than fetch's default response timeout, so Ollama requests don't time out.
const NO_TIMEOUT = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

export function ollamaProvider(model: string, options: OllamaOptions = {}): Provider {
    const host = (options.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    const doFetch = options.fetchImpl ?? (undiciFetch as unknown as typeof fetch);
    let counter = 0;
    return {
        label: `ollama:${model}`,
        async chat(system, messages, tools) {
            const response = await doFetch(`${host}/api/chat`, {
                dispatcher: NO_TIMEOUT,
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    model,
                    stream: false,
                    think: options.think ?? false,
                    options: { num_ctx: options.numCtx ?? 16384, temperature: 0 },
                    tools: tools.map((tool) => ({
                        type: "function",
                        function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
                    })),
                    messages: [{ role: "system", content: system }, ...messages.flatMap(toOllama)],
                }),
            } as RequestInit);
            if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
            const data = (await response.json()) as {
                message?: { content?: string; tool_calls?: Array<{ function: { name: string; arguments: unknown } }> };
                prompt_eval_count?: number;
                eval_count?: number;
            };
            return {
                text: (data.message?.content ?? "").trim(),
                toolCalls: (data.message?.tool_calls ?? []).map((call) => ({
                    id: `call_${++counter}`,
                    name: call.function.name,
                    input: parseArguments(call.function.arguments),
                })),
                usage: { input: data.prompt_eval_count ?? 0, output: data.eval_count ?? 0 },
            };
        },
    };
}

function parseArguments(value: unknown): Record<string, unknown> {
    if (value && typeof value === "object") return value as Record<string, unknown>;
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
        } catch {
            // fall through
        }
    }
    return {};
}

function toOllama(message: ChatMessage): Array<Record<string, unknown>> {
    if (message.role === "user") return [{ role: "user", content: message.text }];
    if (message.role === "assistant") {
        return [
            {
                role: "assistant",
                content: message.text,
                ...(message.toolCalls.length
                    ? { tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.input } })) }
                    : {}),
            },
        ];
    }
    return message.results.map((result) => ({ role: "tool", tool_name: result.name, content: result.text }));
}
