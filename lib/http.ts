import { config } from './config.ts';

const TOKEN_TTL_MS = 50 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 6;
const MAX_BACKOFF_MS = 60_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string, body: string) {
    super(`HTTP ${status} from ${url.split('?')[0]}: ${body.slice(0, 300)}`);
    this.name = 'HttpError';
    this.status = status;
  }
}

// True when a failure is network outage or DAM outage rather than a problem with one asset
export function isOutage(err: unknown): boolean {
  if (err instanceof HttpError) return err.status >= 500 || err.status === 429;
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.message === 'fetch failed')
  );
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: string } | undefined)?.code;
  return code ?? err.message;
}

// Rate limiter
let nextSlotAt = 0;
async function takeRateLimitSlot(): Promise<void> {
  const now = Date.now();
  const startAt = Math.max(now, nextSlotAt);
  nextSlotAt = startAt + 1000 / config.requestsPerSecond;
  if (startAt > now) await sleep(startAt - now);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

// Exponential backoff unless the server has specified wait time
function backoffMs(
  attempt: number,
  retryAfterHeader: string | null = null,
): number {
  const hinted = parseRetryAfter(retryAfterHeader);
  if (hinted !== null) return Math.min(hinted, MAX_BACKOFF_MS * 5);
  const ceiling = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

function logRetry(attempt: number, reason: string, waitMs: number): void {
  process.stderr.write(
    `\n  retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(waitMs / 1000)}s: ${reason}\n`,
  );
}

// -- Auth: one token request at a time - shared by all callers

interface TokenResponse {
  access_token?: string;
}

let token: string | null = null;
let tokenFetchedAt = 0;
let tokenRequest: Promise<string> | null = null;

async function requestToken(): Promise<string> {
  const data = await fetchJson<TokenResponse>(`${config.baseUrl}/oauth/token`, {
    auth: false,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    redirect: 'manual',
  });

  if (!data.access_token) {
    throw new Error('OAuth response did not contain an access_token');
  }

  token = data.access_token;
  tokenFetchedAt = Date.now();
  return token;
}

// Pass token that received 401 to force a refresh unless another request
// replaced it
export function getAccessToken(
  rejectedToken: string | null = null,
): Promise<string> {
  const expired = Date.now() - tokenFetchedAt >= TOKEN_TTL_MS;
  if (token && !expired && token !== rejectedToken)
    return Promise.resolve(token);
  tokenRequest ??= requestToken().finally(() => {
    tokenRequest = null;
  });
  return tokenRequest;
}

// -- Requests

interface RequestOptions extends Omit<RequestInit, 'headers' | 'signal'> {
  auth?: boolean;
  headers?: Record<string, string>;
}

/**
 * Fetch with retries for net drops, timeouts, 429 and 5xx and token
 * refresh on 401. `read` runs inside retry loop so connections that die mid-download
 * are retried
 */
async function request<T>(
  url: string,
  { auth = true, headers = {}, ...init }: RequestOptions,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const sentToken = auth ? await getAccessToken() : null;
    await takeRateLimitSlot();

    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(sentToken && {
            Authorization: `Bearer ${sentToken}`,
            'X-Client-Id': config.clientId,
          }),
          ...headers,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.ok) return await read(res);
    } catch (err) {
      // DNS failure, conn reset, timeout, trucated body...
      lastError = err;
      if (attempt < MAX_RETRIES) {
        const wait = backoffMs(attempt);
        logRetry(attempt, describe(err), wait);
        await sleep(wait);
      }
      continue;
    }

    const body = await res.text();
    lastError = new HttpError(res.status, url, body);

    if (res.status === 401 && sentToken) {
      await getAccessToken(sentToken);
      continue;
    }

    if (!RETRYABLE_STATUS.has(res.status)) throw lastError;
    if (attempt < MAX_RETRIES) {
      const wait = backoffMs(attempt, res.headers.get('retry-after'));
      logRetry(attempt, `HTTP ${res.status}`, wait);
      await sleep(wait);
    }
  }

  throw lastError;
}

export function fetchJson<T>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  return request(url, options, (res) => res.json() as Promise<T>);
}

export function fetchBuffer(
  url: string,
  options: RequestOptions = {},
): Promise<Buffer> {
  return request(
    url,
    { ...options, headers: { Accept: '*/*', ...options.headers } },
    async (res) => Buffer.from(await res.arrayBuffer()),
  );
}
