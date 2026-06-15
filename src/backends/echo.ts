import type { Backend } from "./backend.js";
import type { ChatCompletionRequest, CompletionChunk } from "../types.js";

export class EchoBackend implements Backend {
  readonly name = "echo";

  async chatCompletion(req: ChatCompletionRequest): Promise<AsyncIterable<CompletionChunk>> {
    return this.stream(req);
  }

  private async *stream(req: ChatCompletionRequest): AsyncIterable<CompletionChunk> {
    const last = [...req.messages].reverse().find((m) => m.role === "user");
    const text =
      typeof last?.content === "string"
        ? last.content
        : "Hello from subproxy (echo backend).";
    const reply = `echo[${req.model}]: ${text}`;

    for (const word of reply.split(" ")) {
      yield { textDelta: word + " " };
    }
    yield {
      finishReason: "stop",
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
  }
}
