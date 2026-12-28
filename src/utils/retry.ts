const TRANSIENT_STATUS_RE = /\b(?:HTTP\s*|error\s*\()(408|429|500|502|503|504)\b/i;
const TRANSIENT_MESSAGE_RE =
  /(?:timeout|timed out|etimedout|econnreset|econnrefused|eai_again|enotfound|fetch failed|socket hang up|network error|temporarily unavailable|service unavailable|bad gateway|gateway timeout|rate limit|too many requests|unexpected error|please retry)/i;

/**
 * Returns true if an error looks like a transient network/5xx/rate-limit failure
 * that is safe to retry (and false for permanent 4xx auth/validation errors).
 */
export function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!msg) return false;
  // Never retry explicit auth/permission blocks (400/401/403)
  if (/\((400|401|403)\)/.test(msg) && !TRANSIENT_MESSAGE_RE.test(msg)) {
    return false;
  }
  return TRANSIENT_STATUS_RE.test(msg) || TRANSIENT_MESSAGE_RE.test(msg);
}

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs an async operation and retries on transient failures with exponential backoff.
 */
export async function withTransientRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const sleepFn = options.sleepFn ?? defaultSleep;
  const shouldRetry = options.shouldRetry ?? ((err) => isTransientError(err));

  let lastError: unknown;
  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= options.maxRetries || !shouldRetry(err, attempt + 1)) {
        throw err;
      }
      const delayMs = options.baseDelayMs * Math.pow(2, attempt);
      options.onRetry?.(err, attempt + 1, delayMs);
      await sleepFn(delayMs);
    }
  }
  throw lastError;
}
