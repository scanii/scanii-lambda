const { ScaniiClient: CoreClient, ScaniiError: CoreError } = require('@scanii/core');
const pkg = require('../package.json');

// First backoff step; it doubles per attempt and is capped by maxAttemptDelay.
const BASE_BACKOFF_MSEC = 1000;

// Stop retrying this far before the deadline so the last attempt and result
// handling still have time to run inside the function timeout.
const DEADLINE_MARGIN_MSEC = 5000;

// Only 429, 5xx and transport failures are worth another attempt. Every other
// status (400, 401, 403, ...) is final, and errors that are not Scanii API
// errors (bad events, missing config) never are. Transport failures carry no
// HTTP status; @scanii/core reports that as 0.
function isRetryable(error) {
  if (!(error instanceof CoreError)) {
    return false;
  }
  return !error.statusCode || error.statusCode === 429 || error.statusCode >= 500;
}

/**
 * Retry wrapper around the @scanii/core ScaniiClient.
 *
 * Retries only retryable failures (429, 5xx, transport). A 429 waits for the
 * server's Retry-After when present; other retryable failures use exponential
 * backoff with jitter. Retries stop before `options.deadline` (epoch millis)
 * so the function does not run out of time mid-retry. When retries run out,
 * ScaniiError is thrown so the caller (and Lambda's async invocation retries)
 * can react; non-retryable errors are rethrown as-is.
 */
class ScaniiClient {
  constructor(key, secret, endpoint, maxAttempts = 3, maxAttemptDelay = 1000, options = {}) {
    this.maxAttempts = maxAttempts;
    this.maxAttemptDelay = maxAttemptDelay;
    this.deadline = options.deadline;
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
    if (this.deadline !== undefined && Date.now() + wait + DEADLINE_MARGIN_MSEC > this.deadline) {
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
