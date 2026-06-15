import type { ModelAlias } from "../config.js";
import type { ChatCompletionRequest, ChatMessage, ToolDef } from "../types.js";

interface ContentPart {
  type: string;
  text?: string;
}

function messageText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as ContentPart[])
      .filter((p) => p.type === "text" || p.type === "input_text")
      .map((p) => p.text ?? "")
      .join("");
  }
  return "";
}

function toInputItems(messages: ChatMessage[]): unknown[] {
  const items: unknown[] = [];

  for (const msg of messages) {
    if (msg.role === "tool") {
      items.push({
        type: "function_call_output",
        call_id: msg.tool_call_id ?? "",
        output: messageText(msg.content),
      });
      continue;
    }

    if (msg.role === "assistant") {
      const text = messageText(msg.content);
      if (text) {
        items.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        });
      }
      for (const call of msg.tool_calls ?? []) {
        items.push({
          type: "function_call",
          name: call.function.name,
          arguments: call.function.arguments,
          call_id: call.id,
        });
      }
      continue;
    }

    items.push({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: messageText(msg.content) }],
    });
  }

  return items;
}

function toResponsesTools(tools: ToolDef[] | undefined): unknown[] {
  if (!tools?.length) return [];
  return tools.map((t) => ({
    type: "function",
    name: t.function.name,
    description: t.function.description ?? "",
    strict: false,
    parameters: t.function.parameters ?? { type: "object", properties: {} },
  }));
}

function toToolChoice(choice: unknown): unknown {
  if (typeof choice === "string") return choice;
  if (choice && typeof choice === "object" && "function" in choice) {
    const fn = (choice as { function?: { name?: string } }).function;
    if (fn?.name) return { type: "function", name: fn.name };
  }
  return "auto";
}

export interface TranslateOptions {
  model: ModelAlias;
  instructions: string;
  promptCacheKey: string;
}

export function toResponsesRequest(req: ChatCompletionRequest, opts: TranslateOptions): Record<string, unknown> {
  const tools = toResponsesTools(req.tools);
  const reasoning = opts.model.reasoningEffort
    ? { effort: opts.model.reasoningEffort, summary: "auto" }
    : null;

  const systemTexts = req.messages
    .filter((m) => m.role === "system")
    .map((m) => messageText(m.content))
    .filter(Boolean);
  const conversation = req.messages.filter((m) => m.role !== "system");
  const instructions = [opts.instructions, ...systemTexts].filter(Boolean).join("\n\n");

  const body: Record<string, unknown> = {
    model: opts.model.upstreamModel,
    input: toInputItems(conversation),
    tools,
    tool_choice: req.tools?.length ? toToolChoice(req.tool_choice) : "auto",
    parallel_tool_calls: false,
    reasoning,
    store: false,
    stream: true,
    include: reasoning ? ["reasoning.encrypted_content"] : [],
    prompt_cache_key: opts.promptCacheKey,
  };

  if (instructions) body.instructions = instructions;

  return body;
}
