import type { ChatCompletionRequest, CompletionChunk } from "../types.js";

export interface Backend {
  readonly name: string;
  init?(): Promise<void>;
  chatCompletion(req: ChatCompletionRequest): Promise<AsyncIterable<CompletionChunk>>;
}
