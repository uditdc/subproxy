import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Config } from "../config.js";
import { log } from "../log.js";

const TokenData = z.object({
  id_token: z.string().optional(),
  access_token: z.string(),
  refresh_token: z.string().optional(),
  account_id: z.string().nullish(),
});

const AuthDotJson = z
  .object({
    auth_mode: z.string().nullish(),
    OPENAI_API_KEY: z.string().nullish(),
    tokens: TokenData.optional(),
    last_refresh: z.string().nullish(),
  })
  .passthrough();

type AuthDotJson = z.infer<typeof AuthDotJson>;

export class CredentialError extends Error {}

export class CredentialManager {
  private readonly path: string;
  private auth: AuthDotJson | undefined;

  constructor(config: Config) {
    this.path = config.oauthFile ?? join(config.codexHome, "auth.json");
  }

  get authFilePath(): string {
    return this.path;
  }

  get accountId(): string | undefined {
    return this.auth?.tokens?.account_id ?? undefined;
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new CredentialError(
          `No Codex credentials at ${this.path}. Run \`codex login\` (ChatGPT) first, ` +
            `or point --oauth-file / CODEX_HOME at the right location.`,
        );
      }
      throw new CredentialError(`Cannot read ${this.path}: ${String(err)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CredentialError(`${this.path} is not valid JSON.`);
    }

    const result = AuthDotJson.safeParse(parsed);
    if (!result.success) {
      throw new CredentialError(`${this.path} has an unexpected shape: ${result.error.issues[0]?.message}`);
    }

    if (!result.data.tokens?.access_token) {
      const mode = result.data.auth_mode ?? (result.data.OPENAI_API_KEY ? "apikey" : "unknown");
      throw new CredentialError(
        `${this.path} has no ChatGPT OAuth tokens (auth_mode=${mode}). ` +
          `Run \`codex login\` with a ChatGPT account so an access_token is written.`,
      );
    }

    this.auth = result.data;
    log.info("loaded Codex credentials", {
      path: this.path,
      authMode: result.data.auth_mode ?? "unset",
      hasAccount: Boolean(this.accountId),
      lastRefresh: result.data.last_refresh ?? "unknown"
    });
  }

  async reload(): Promise<void> {
    log.debug("re-reading auth file for refreshed tokens");
    await this.load();
  }

  getAccessToken(): string {
    const token = this.auth?.tokens?.access_token;
    if (!token) {
      throw new CredentialError("Credentials not loaded. Call load() first.");
    }
    return token;
  }
}
