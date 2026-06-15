export interface OpenAIError {
  error: { message: string; type: string; param: string | null; code: string | null };
}

export function openAIError(
  message: string,
  type: string,
  code: string | null = null,
): OpenAIError {
  return { error: { message, type, param: null, code } };
}

export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly openAIType: string,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }

  toResponse(): OpenAIError {
    return openAIError(this.message, this.openAIType, this.code);
  }
}
