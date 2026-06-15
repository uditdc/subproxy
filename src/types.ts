import { z } from "zod";

export const ChatRole = z.enum(["system", "user", "assistant", "tool"]);

const ContentPart = z.object({
  type: z.string(),
  text: z.string().optional(),
});

export const ChatMessage = z.object({
  role: ChatRole,
  content: z.union([z.string(), z.array(ContentPart), z.null()]).optional(),
  name: z.string().optional(),
  tool_call_id: z.string().optional(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        type: z.literal("function"),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
});

export const ToolDef = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string(),
    description: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
  }),
});

export const ChatCompletionRequest = z
  .object({
    model: z.string(),
    messages: z.array(ChatMessage).min(1),
    stream: z.boolean().optional().default(false),
    tools: z.array(ToolDef).optional(),
    tool_choice: z.unknown().optional(),
    temperature: z.number().optional(),
    max_tokens: z.number().optional(),
  })
  .passthrough();

export type ChatMessage = z.infer<typeof ChatMessage>;
export type ToolDef = z.infer<typeof ToolDef>;
export type ChatCompletionRequest = z.infer<typeof ChatCompletionRequest>;

export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface CompletionChunk {
  textDelta?: string;
  toolCall?: ToolCallDelta;
  finishReason?: "stop" | "length" | "tool_calls" | "content_filter";
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}
