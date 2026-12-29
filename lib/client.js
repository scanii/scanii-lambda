const { ScaniiClient: CoreClient, ScaniiError: CoreError } = require('@scanii/core');
const pkg = require('../package.json');

// First backoff step; it doubles per attempt and is capped by maxAttemptDelay.
const BASE_BACKOFF_MSEC = 1000;

// Stop retrying this far before the deadline so the last attempt and result
// handling still have time to run inside the function timeout.
const DEADLINE_MARGIN_MSEC = 5000;

// Node/undici transport failure codes. @scanii/core wraps fetch-level
// failures in ScaniiError, but an interrupted response body (a stream that
// dies mid-read) surfaces raw, so classify those by code.
const TRANSPORT_ERROR_CODES = new Set([
  'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE',
  'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

// Only 429, 5xx and transport failures are worth another attempt. Every other
// status (400, 401, 403, ...) is final, and errors that are not Scanii API
// errors (bad events, missing config) never are. Transport failures carry no
// HTTP status; @scanii/core reports that as 0.
function isRetryable(error) {
  if (error instanceof CoreError) {
    return !error.statusCode || error.statusCode === 429 || error.statusCode >= 500;
  }
  // Node's native fetch surfaces an interrupted response body as
  // TypeError('terminated') with the transport code on the cause, so walk
  // the cause chain rather than checking error.code alone.
  let current = error;
  for (let depth = 0; depth < 3 && current; depth++) {
    if (current.code && TRANSPORT_ERROR_CODES.has(current.code)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Retry wrapper around the @scanii/core ScaniiClient.
 *
 * Retries only retryable failures (429, 5xx, transport). A 429 waits for the
 * server's Retry-After when present; other retryable failures use exponential
 * backoff with jitter. Retries stop before `options.deadline` (epoch millis)
 * so the function does not run out of time mid-retry, and before
 * `options.urlExpiresAt` so a retry never submits an expired signed URL. When
 * retries run out, ScaniiError is thrown so the caller (and Lambda's async
 * invocation retries) can react; non-retryable errors are rethrown as-is.
 */
class ScaniiClient {
  constructor(key, secret, endpoint, maxAttempts = 3, maxAttemptDelay = 1000, options = {}) {
    this.maxAttempts = maxAttempts;
    this.maxAttemptDelay = maxAttemptDelay;
    this.deadline = options.deadline;
    this.urlExpiresAt = options.urlExpiresAt;
    this._client = new CoreClient({
      key,
      secret,
      endpoint,
      userAgent: `scanii-lambda/${pkg.version}`,
    });
  }

  async fetch(location, metadata, callback) {
    return this._retry(() => this._client.fetch(location, metadata, callback));
  }

  async retrieve(id) {
    return this._retry(() => this._client.retrieve(id));
  }

  async _retry(func) {
    let attempts = 0;
    let lastError;
    while (attempts < this.maxAttempts) {
      attempts++;
      try {
        return await func();
      } catch (e) {
        if (!isRetryable(e)) {
          throw e;
        }
        lastError = e;
        console.error(`scanii attempt ${attempts} failed: ${e.message}`);
        if (attempts >= this.maxAttempts) {
          break;
        }
        const wait = this._waitMillis(attempts, e);
        if (wait === null) {
          console.error('no time left for another attempt, giving up');
          break;
        }
        console.log(`retrying, waiting ${wait}ms`);
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
    throw new ScaniiError(attempts, lastError);
  }

  // Millis to wait before the next attempt, or null when waiting would push
  // past the deadline.
  _waitMillis(attempt, error) {
    let wait;
    if (error.statusCode === 429 && typeof error.retryAfter === 'number') {
      wait = error.retryAfter * 1000;
    } else {
      const cap = Math.min(this.maxAttemptDelay, BASE_BACKOFF_MSEC * 2 ** (attempt - 1));
      wait = Math.round(Math.random() * cap);
    }
    // Stop when the next attempt would land past the function deadline, or
    // when the signed URL would be expired by then: submitting an expired URL
    // is accepted by Scanii but its fetch fails later with nothing visible.
    let limit;
    if (this.deadline !== undefined && this.urlExpiresAt !== undefined) {
      limit = Math.min(this.deadline, this.urlExpiresAt);
    } else {
      limit = this.deadline !== undefined ? this.deadline : this.urlExpiresAt;
    }
    if (limit !== undefined && Date.now() + wait + DEADLINE_MARGIN_MSEC > limit) {
      return null;
    }
    return wait;
  }
}

class ScaniiError extends Error {
  constructor(attempts, cause) {
    super(`Scanii ERROR, could not get a successful response from service after ${attempts} attempts`);
    this.attempts = attempts;
    this.cause = cause;
  }
}

exports.ScaniiClient = ScaniiClient;
exports.ScaniiError = ScaniiError;
