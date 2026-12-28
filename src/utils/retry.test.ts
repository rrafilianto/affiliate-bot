import { describe, expect, it, vi } from 'vitest';
import { isTransientError, withTransientRetry } from './retry.js';

describe('retry utility', () => {
  it('distinguishes transient network/5xx errors from permanent 4xx errors', () => {
    expect(isTransientError(new Error('Threads API error (503): Service Unavailable'))).toBe(true);
    expect(isTransientError(new Error('Threads API HTTP 502: Bad Gateway'))).toBe(true);
    expect(isTransientError(new Error('Threads API error (429): Too Many Requests'))).toBe(true);
    expect(isTransientError(new Error('TypeError: fetch failed (ECONNRESET)'))).toBe(true);
    expect(isTransientError(new Error('Timeout menunggu Threads media container'))).toBe(true);

    expect(isTransientError(new Error('Threads API error (400): API access blocked.'))).toBe(false);
    expect(isTransientError(new Error('Threads API error (401): Invalid OAuth access token'))).toBe(false);
    expect(isTransientError(new Error('Threads API error (403): Permission denied'))).toBe(false);
  });

  it('retries transient errors and succeeds without retrying permanent errors', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    let calls = 0;

    const result = await withTransientRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('Threads API error (502): Bad Gateway');
        return 'ok';
      },
      { maxRetries: 2, baseDelayMs: 1000, sleepFn },
    );

    expect(result).toBe('ok');
    expect(calls).toBe(2);
    expect(sleepFn).toHaveBeenCalledTimes(1);
    expect(sleepFn).toHaveBeenCalledWith(1000);

    // Permanent error should throw immediately on first try
    let permCalls = 0;
    await expect(
      withTransientRetry(
        async () => {
          permCalls += 1;
          throw new Error('Threads API error (400): API access blocked.');
        },
        { maxRetries: 2, baseDelayMs: 1000, sleepFn },
      ),
    ).rejects.toThrow('API access blocked');
    expect(permCalls).toBe(1);
  });
});
