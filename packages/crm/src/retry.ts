import { CrmHttpError } from "./types.js";

/** Retries rate limits (429) and server errors (5xx) with exponential backoff. Other errors fail fast. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 5, baseMs = 500, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const retryable = err instanceof CrmHttpError && (err.status === 429 || err.status >= 500);
      if (!retryable || i >= attempts) throw err;
      const wait = err.retryAfterSeconds ? err.retryAfterSeconds * 1000 : baseMs * 2 ** (i - 1);
      await sleep(wait);
    }
  }
}
