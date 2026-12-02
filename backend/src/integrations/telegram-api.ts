import { AppError } from "../errors.ts";

export class TelegramRequestError extends AppError {
  retryAfter: number;
  retryable: boolean;
  uncertain: boolean;
  constructor(
    code: string,
    retryAfter = 0,
    retryable = false,
    uncertain = false,
  ) {
    super(code, 502);
    this.retryAfter = retryAfter;
    this.retryable = retryable;
    this.uncertain = uncertain;
  }
}
export function telegramResponseError(
  status: number,
  body: any,
): TelegramRequestError {
  const code = Number(body?.error_code || status);
  if (code === 429)
    return new TelegramRequestError(
      "telegramRateLimited",
      Math.min(86400, Math.max(1, Number(body?.parameters?.retry_after) || 30)),
      true,
    );
  if (code === 401) return new TelegramRequestError("telegramUnauthorized");
  if (code === 403) return new TelegramRequestError("telegramForbidden");
  if (code === 409)
    return new TelegramRequestError("telegramConflict", 30, true);
  if (code >= 500)
    return new TelegramRequestError("telegramUnavailable", 30, false, true);
  return new TelegramRequestError("telegramRequestFailed");
}
export function telegramNetworkError(error: unknown): TelegramRequestError {
  const code = (error as any)?.cause?.code || (error as any)?.code;
  const notSent = [
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "ENETUNREACH",
  ].includes(code);
  return new TelegramRequestError("telegramUnavailable", 15, notSent, !notSent);
}
export function telegramOwner(config: { token: string; chatId: string }) {
  return { botId: config.token.split(":")[0], chatId: config.chatId };
}
