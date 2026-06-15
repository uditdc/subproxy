import { homedir } from "node:os";
import { join } from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type ReasoningEffort = "minimal" | "low" | "medium" | "high";

export type InstructionsMode = "codex" | "general" | "off";

export interface ModelAlias {
  id: string;
  upstreamModel: string;
  promptFile: string;
  reasoningEffort?: ReasoningEffort;
}

export interface Config {
  port: number;
  host: string;
  oauthFile: string | undefined;
  codexHome: string;
  proxyApiKey: string | undefined;
  logLevel: LogLevel;
  backend: "codex" | "echo";
  instructionsMode: InstructionsMode;
  codexVersion: string;
  originator: string;
  baseUrl: string;
  models: ModelAlias[];
}

const DEFAULT_PORT = 11434;
const DEFAULT_CODEX_VERSION = "0.139.0";

function flagValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
    if (arg === `--${name}`) {
      const idx = process.argv.indexOf(arg);
      return process.argv[idx + 1];
    }
  }
  return undefined;
}

function resolveCodexHome(): string {
  return process.env.CODEX_HOME ?? join(homedir(), ".codex");
}

function parseInstructionsMode(value: string | undefined): InstructionsMode {
  const v = (value ?? "").toLowerCase();
  if (/^(0|false|off|none)$/.test(v)) return "off";
  if (v === "general") return "general";
  return "codex";
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? DEFAULT_PORT),
    host: "127.0.0.1",
    oauthFile: flagValue("oauth-file") ?? undefined,
    codexHome: resolveCodexHome(),
    proxyApiKey: process.env.PROXY_API_KEY || undefined,
    logLevel: (process.env.LOG_LEVEL as LogLevel) ?? "info",
    backend: (process.env.BACKEND as "codex" | "echo") ?? "codex",
    instructionsMode: parseInstructionsMode(process.env.CODEX_INSTRUCTIONS),
    codexVersion: process.env.CODEX_VERSION ?? DEFAULT_CODEX_VERSION,
    originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ?? "codex_cli_rs",
    baseUrl: process.env.CODEX_BASE_URL ?? "https://chatgpt.com/backend-api/codex",
    models: [
      { id: "gpt-5-codex", upstreamModel: "gpt-5-codex", promptFile: "gpt-5-codex.md", reasoningEffort: "medium" },
      { id: "gpt-5.4-mini", upstreamModel: "gpt-5.4-mini", promptFile: "gpt-5.md", reasoningEffort: "medium" },
    ],
  };
}
