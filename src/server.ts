import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { loadConfig } from "./config.js";
import { log, setLogLevel } from "./log.js";
import { openAIError, UpstreamError } from "./errors.js";
import { ChatCompletionRequest } from "./types.js";
import type { Backend } from "./backends/backend.js";
import { EchoBackend } from "./backends/echo.js";
import { CodexBackend } from "./backends/codex.js";
import { CredentialManager } from "./auth/credentials.js";
import { accumulate, toSSE } from "./translate/response.js";

const config = loadConfig();
setLogLevel(config.logLevel);

const backend: Backend =
  config.backend === "echo" ? new EchoBackend() : new CodexBackend(config, new CredentialManager(config));

const app = new Hono();

app.use("/v1/*", async (c, next) => {
  if (!config.proxyApiKey) return next();
  const auth = c.req.header("authorization");
  const presented = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (presented !== config.proxyApiKey) {
    return c.json(openAIError("Invalid proxy API key.", "invalid_request_error", "invalid_api_key"), 401);
  }
  return next();
});

app.get("/health", (c) => c.json({ status: "ok" }));

app.get("/v1/models", (c) =>
  c.json({
    object: "list",
    data: config.models.map((m) => ({
      id: m.id,
      object: "model",
      created: 0,
      owned_by: "subproxy",
    })),
  }),
);

app.post("/v1/chat/completions", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(openAIError("Request body is not valid JSON.", "invalid_request_error"), 400);
  }

  const parsed = ChatCompletionRequest.safeParse(body);
  if (!parsed.success) {
    return c.json(
      openAIError(parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_request_error"),
      400,
    );
  }

  const req = parsed.data;
  log.info("chat.completions", { model: req.model, stream: req.stream, messages: req.messages.length });

  let chunks: AsyncIterable<import("./types.js").CompletionChunk>;
  try {
    chunks = await backend.chatCompletion(req);
  } catch (err) {
    if (err instanceof UpstreamError) {
      log.error("upstream open failed", { status: err.status, message: err.message });
      return c.json(err.toResponse(), err.status as 400);
    }
    log.error("backend failed", { error: String(err) });
    return c.json(openAIError(String(err), "api_error"), 502);
  }

  if (req.stream) {
    return streamSSE(c, async (stream) => {
      try {
        for await (const line of toSSE(chunks, req.model)) {
          await stream.write(line);
        }
      } catch (err) {
        log.error("stream failed", { error: String(err) });
        await stream.write(`data: ${JSON.stringify(openAIError(String(err), "api_error"))}\n\n`);
        await stream.write("data: [DONE]\n\n");
      }
    });
  }

  try {
    const completion = await accumulate(chunks, req.model);
    return c.json(completion);
  } catch (err) {
    log.error("completion failed", { error: String(err) });
    return c.json(openAIError(String(err), "api_error"), 502);
  }
});

async function main() {
  try {
    await backend.init?.();
  } catch (err) {
    log.error(`backend "${backend.name}" failed to start: ${String(err)}`);
    process.exit(1);
  }

  serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    log.info(`subproxy listening on http://${config.host}:${info.port}`, {
      backend: backend.name,
      instructions: config.instructionsMode,
    });
  });
}

void main();
