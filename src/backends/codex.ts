import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { arch, release, type as osType } from "node:os";
import type { Backend } from "./backend.js";
import type { Config, ModelAlias } from "../config.js";
import type { ChatCompletionRequest, CompletionChunk } from "../types.js";
import type { CredentialManager } from "../auth/credentials.js";
import { toResponsesRequest } from "../translate/request.js";
import { parseSSE } from "../translate/sse.js";
import { UpstreamError } from "../errors.js";
import { log } from "../log.js";

const PROMPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "prompts");
const GENERAL_PROMPT_FILE = "general.md";

async function* iterateBody(body: ReadableStream<Uint8Array> | null): AsyncIterable<Uint8Array> {
  if (!body) throw new UpstreamError(502, "api_error", "Upstream returned no response body.");
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

export class CodexBackend implements Backend {
  readonly name = "codex";
  private readonly prompts = new Map<string, string>();
  private generalInstructions = "";
  private readonly userAgent: string;

  constructor(
    private readonly config: Config,
    private readonly credentials: CredentialManager,
  ) {
    this.userAgent = `${config.originator}/${config.codexVersion} (${osType()} ${release()}; ${arch()})`;
  }

  async init(): Promise<void> {
    await this.credentials.load();
    const mode = this.config.instructionsMode;
    if (mode === "off") {
      log.warn("CODEX_INSTRUCTIONS=off: omitting instructions block (the live endpoint rejects this)");
      return;
    }
    if (mode === "general") {
      this.generalInstructions = await readFile(join(PROMPTS_DIR, GENERAL_PROMPT_FILE), "utf8");
      return;
    }
    for (const model of this.config.models) {
      const text = await readFile(join(PROMPTS_DIR, model.promptFile), "utf8");
      this.prompts.set(model.promptFile, text);
    }
  }

  private resolveModel(id: string): { alias: ModelAlias; instructions: string } {
    const alias =
      this.config.models.find((m) => m.id === id) ??
      ({ id, upstreamModel: id, promptFile: "gpt-5-codex.md", reasoningEffort: "medium" } satisfies ModelAlias);
    const instructions =
      this.config.instructionsMode === "off"
        ? ""
        : this.config.instructionsMode === "general"
          ? this.generalInstructions
          : (this.prompts.get(alias.promptFile) ?? "");
    return { alias, instructions };
  }

  private headers(token: string, sessionId: string): Record<string, string> {
    const h: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      originator: this.config.originator,
      version: this.config.codexVersion,
      "User-Agent": this.userAgent,
      "session-id": sessionId,
      "thread-id": sessionId,
    };
    const account = this.credentials.accountId;
    if (account) h["ChatGPT-Account-ID"] = account;
    return h;
  }

  async chatCompletion(req: ChatCompletionRequest): Promise<AsyncIterable<CompletionChunk>> {
    const { alias, instructions } = this.resolveModel(req.model);
    const sessionId = randomUUID();
    const body = toResponsesRequest(req, { model: alias, instructions, promptCacheKey: sessionId });

    const response = await this.send(body, sessionId);
    return this.mapStream(iterateBody(response.body));
  }

  private async send(body: Record<string, unknown>, sessionId: string): Promise<Response> {
    const url = `${this.config.baseUrl}/responses`;
    const payload = JSON.stringify(body);

    let response = await fetch(url, {
      method: "POST",
      headers: this.headers(this.credentials.getAccessToken(), sessionId),
      body: payload,
    });

    if (response.status === 401) {
      log.warn("upstream 401, re-reading auth file and retrying once");
      await this.credentials.reload();
      response = await fetch(url, {
        method: "POST",
        headers: this.headers(this.credentials.getAccessToken(), sessionId),
        body: payload,
      });
    }

    if (!response.ok) throw await this.toUpstreamError(response);
    return response;
  }

  private async toUpstreamError(response: Response): Promise<UpstreamError> {
    const detail = (await response.text().catch(() => "")).slice(0, 500);
    log.error("upstream error", { status: response.status, detail });
    if (response.status === 401) {
      return new UpstreamError(
        401,
        "invalid_request_error",
        "Codex credentials are invalid or expired. Run `codex login` to refresh, then retry.",
        "invalid_api_key",
      );
    }
    if (response.status === 429) {
      return new UpstreamError(429, "rate_limit_exceeded", detail || "Codex quota exhausted.", "rate_limit_exceeded");
    }
    if (response.status >= 500) {
      return new UpstreamError(502, "api_error", `Upstream ${response.status}: ${detail}`);
    }
    return new UpstreamError(response.status, "invalid_request_error", detail || `Upstream ${response.status}`);
  }

  private async *mapStream(body: AsyncIterable<Uint8Array>): AsyncIterable<CompletionChunk> {
    const indexByItem = new Map<string, number>();
    const argsStreamed = new Set<number>();
    let nextIndex = 0;

    const register = (idx: number, ...keys: (string | undefined)[]) => {
      for (const key of keys) if (key) indexByItem.set(key, idx);
    };

    for await (const msg of parseSSE(body)) {
      if (msg.data === "[DONE]") break;

      let event: ResponsesEvent;
      try {
        event = JSON.parse(msg.data) as ResponsesEvent;
      } catch {
        log.warn("skipping malformed SSE frame");
        continue;
      }

      switch (event.type) {
        case "response.output_text.delta":
          if (event.delta) yield { textDelta: event.delta };
          break;

        case "response.output_item.added": {
          const item = event.item;
          if (item?.type === "function_call") {
            const idx = nextIndex++;
            register(idx, item.id, item.call_id);
            yield { toolCall: { index: idx, id: item.call_id, name: item.name, arguments: "" } };
          }
          break;
        }

        case "response.function_call_arguments.delta":
        case "response.custom_tool_call_input.delta": {
          const key = event.item_id ?? event.call_id;
          let idx = key ? indexByItem.get(key) : undefined;
          if (idx === undefined) {
            idx = nextIndex++;
            register(idx, event.item_id, event.call_id);
          }
          argsStreamed.add(idx);
          if (event.delta) yield { toolCall: { index: idx, arguments: event.delta } };
          break;
        }

        case "response.output_item.done": {
          const item = event.item;
          if (item?.type !== "function_call") break;
          const key = item.id ?? item.call_id;
          const idx = key ? indexByItem.get(key) : undefined;
          if (idx === undefined) {
            const fresh = nextIndex++;
            yield { toolCall: { index: fresh, id: item.call_id, name: item.name, arguments: item.arguments ?? "" } };
          } else if (!argsStreamed.has(idx)) {
            yield { toolCall: { index: idx, arguments: item.arguments ?? "" } };
          }
          break;
        }

        case "response.completed":
          yield { finishReason: "stop", usage: mapUsage(event.response?.usage) };
          return;

        case "response.incomplete":
          yield {
            finishReason: event.response?.incomplete_details?.reason === "max_output_tokens" ? "length" : "stop",
          };
          return;

        case "response.failed": {
          const err = event.response?.error;
          throw new UpstreamError(502, "api_error", err?.message ?? "Upstream response failed.", err?.code ?? null);
        }
      }
    }
  }
}

function mapUsage(usage: ResponsesUsage | undefined): CompletionChunk["usage"] {
  if (!usage) return undefined;
  const prompt = usage.input_tokens ?? 0;
  const completion = usage.output_tokens ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: usage.total_tokens ?? prompt + completion,
  };
}

interface ResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

interface ResponsesItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
}

interface ResponsesEvent {
  type: string;
  delta?: string;
  item?: ResponsesItem;
  item_id?: string;
  call_id?: string;
  response?: {
    usage?: ResponsesUsage;
    error?: { code?: string; message?: string };
    incomplete_details?: { reason?: string };
  };
}
