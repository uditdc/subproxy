import { randomUUID } from "node:crypto";
import type { CompletionChunk, ToolCallDelta } from "../types.js";

type FinishReason = NonNullable<CompletionChunk["finishReason"]>;

interface ToolCallAcc {
  id: string;
  name: string;
  arguments: string;
}

function newId(): string {
  return `chatcmpl-${randomUUID().replace(/-/g, "")}`;
}

function created(): number {
  return Math.floor(Date.now() / 1000);
}

function applyToolDelta(acc: Map<number, ToolCallAcc>, delta: ToolCallDelta): void {
  const existing = acc.get(delta.index) ?? { id: "", name: "", arguments: "" };
  if (delta.id) existing.id = delta.id;
  if (delta.name) existing.name = delta.name;
  if (delta.arguments) existing.arguments += delta.arguments;
  acc.set(delta.index, existing);
}

export async function accumulate(
  chunks: AsyncIterable<CompletionChunk>,
  model: string,
) {
  let text = "";
  const toolCalls = new Map<number, ToolCallAcc>();
  let finishReason: FinishReason = "stop";
  let usage: CompletionChunk["usage"];

  for await (const chunk of chunks) {
    if (chunk.textDelta) text += chunk.textDelta;
    if (chunk.toolCall) applyToolDelta(toolCalls, chunk.toolCall);
    if (chunk.finishReason) finishReason = chunk.finishReason;
    if (chunk.usage) usage = chunk.usage;
  }

  const tool_calls = [...toolCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, t]) => ({
      id: t.id,
      type: "function" as const,
      function: { name: t.name, arguments: t.arguments },
    }));

  return {
    id: newId(),
    object: "chat.completion" as const,
    created: created(),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant" as const,
          content: text || null,
          ...(tool_calls.length ? { tool_calls } : {}),
        },
        finish_reason: tool_calls.length ? "tool_calls" : finishReason,
      },
    ],
    usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

function sse(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export async function* toSSE(
  chunks: AsyncIterable<CompletionChunk>,
  model: string,
): AsyncIterable<string> {
  const id = newId();
  const ts = created();
  const base = { id, object: "chat.completion.chunk", created: ts, model };

  yield sse({
    ...base,
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
  });

  let finishReason: FinishReason = "stop";
  let sawToolCall = false;

  for await (const chunk of chunks) {
    if (chunk.textDelta) {
      yield sse({
        ...base,
        choices: [{ index: 0, delta: { content: chunk.textDelta }, finish_reason: null }],
      });
    }
    if (chunk.toolCall) {
      sawToolCall = true;
      const tc = chunk.toolCall;
      yield sse({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: tc.index,
                  ...(tc.id ? { id: tc.id } : {}),
                  type: "function",
                  function: {
                    ...(tc.name ? { name: tc.name } : {}),
                    ...(tc.arguments ? { arguments: tc.arguments } : {}),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
    }
    if (chunk.finishReason) finishReason = chunk.finishReason;
  }

  yield sse({
    ...base,
    choices: [
      { index: 0, delta: {}, finish_reason: sawToolCall ? "tool_calls" : finishReason },
    ],
  });
  yield "data: [DONE]\n\n";
}
