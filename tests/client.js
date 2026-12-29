const assert = require('assert')
const http = require('http')
const nock = require('nock')
const scanii = require("../lib/client");

const ENDPOINT = 'https://api-us1.scanii.com';

// Helpers for common nock replies
const okFetch = () =>
  nock(ENDPOINT)
    .post('/v2.2/files/fetch')
    .reply(202, '{"id":"abc123"}', { Location: `${ENDPOINT}/v2.2/files/abc123` });

const failFetch = () =>
  nock(ENDPOINT)
    .post('/v2.2/files/fetch')
    .reply(555, '{"error":"server error"}');

const okRetrieve = (id) =>
  nock(ENDPOINT)
    .get(`/v2.2/files/${id}`)
    .reply(200, `{"id":"${id}","findings":[]}`);

const failRetrieve = (id) =>
  nock(ENDPOINT)
    .get(`/v2.2/files/${id}`)
    .reply(555, '{"error":"server error"}');

const rateLimitedFetch = (retryAfterSeconds) => {
  const headers = retryAfterSeconds === undefined ? {} : { 'Retry-After': String(retryAfterSeconds) };
  return nock(ENDPOINT)
    .post('/v2.2/files/fetch')
    .reply(429, '{"error":"rate limit exceeded"}', headers);
};

const badRequestFetch = () =>
  nock(ENDPOINT)
    .post('/v2.2/files/fetch')
    .reply(400, '{"error":"bad request"}');

describe('client tests', () => {
  afterEach(function () {
    nock.cleanAll();
  });

  describe('fetch retry', () => {
    it('succeeds on first attempt with no retry', async function () {
      okFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const result = await client.fetch('https://acme.com', {}, 'https://acme.com/callback');
      assert.strictEqual(result.id, 'abc123');
    });

    it('succeeds after one transient failure', async function () {
      failFetch();
      okFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const result = await client.fetch('https://acme.com', {}, 'https://acme.com/callback');
      assert.strictEqual(result.id, 'abc123');
    });

    it('throws ScaniiError after exhausting all attempts', async function () {
      failFetch();
      failFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 2, 0);
      await assert.rejects(
        () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
        (e) => {
          assert.strictEqual(e.attempts, 2);
          assert.ok(e.message.includes('2 attempts'));
          return true;
        }
      );
    });

    it('respects maxAttempts across multiple failures', async function () {
      for (let i = 0; i < 5; i++) failFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 5, 0);
      await assert.rejects(
        () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
        (e) => {
          assert.strictEqual(e.attempts, 5);
          return true;
        }
      );
    });
  });

  describe('retrieve retry', () => {
    it('succeeds on first attempt with no retry', async function () {
      okRetrieve('123');
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const result = await client.retrieve('123');
      assert.strictEqual(result.id, '123');
    });

    it('succeeds after one transient failure', async function () {
      failRetrieve('123');
      okRetrieve('123');
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const result = await client.retrieve('123');
      assert.strictEqual(result.id, '123');
    });

    it('throws ScaniiError after exhausting all attempts', async function () {
      failRetrieve('123');
      failRetrieve('123');
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 2, 0);
      await assert.rejects(
        () => client.retrieve('123'),
        (e) => {
          assert.strictEqual(e.attempts, 2);
          assert.ok(e.message.includes('2 attempts'));
          return true;
        }
      );
    });
  });

  describe('rate limit and non-retryable handling', () => {
    it('retries a 429 and waits for Retry-After', async function () {
      rateLimitedFetch(1);
      okFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const start = Date.now();
      const result = await client.fetch('https://acme.com', {}, 'https://acme.com/callback');
      assert.strictEqual(result.id, 'abc123');
      assert.ok(Date.now() - start >= 900, 'should have waited for Retry-After: 1');
    });

    it('does not retry a 400', async function () {
      badRequestFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 5, 0);
      await assert.rejects(
        () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
        (e) => {
          assert.strictEqual(e.statusCode, 400);
          return true;
        }
      );
      assert.ok(nock.isDone(), 'the 400 should have been the only request made');
    });

    it('retries transport errors', async function () {
      nock(ENDPOINT).post('/v2.2/files/fetch').replyWithError('ECONNREFUSED');
      okFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      const result = await client.fetch('https://acme.com', {}, 'https://acme.com/callback');
      assert.strictEqual(result.id, 'abc123');
    });

    it('throws ScaniiError when repeated 429s run out', async function () {
      rateLimitedFetch();
      rateLimitedFetch();
      rateLimitedFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      await assert.rejects(
        () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
        (e) => {
          assert.strictEqual(e.attempts, 3);
          assert.ok(e.cause, 'the exhausted error should keep the last failure as cause');
          assert.strictEqual(e.cause.statusCode, 429);
          return true;
        }
      );
    });

    it('stops retrying before the deadline', async function () {
      rateLimitedFetch();
      rateLimitedFetch();
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 5, 0, { deadline: Date.now() + 100 });
      await assert.rejects(
        () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
        (e) => {
          assert.strictEqual(e.attempts, 1);
          return true;
        }
      );
      assert.strictEqual(nock.pendingMocks().length, 1, 'the second attempt should not have been made');
    });

    it('retries raw transport errors from interrupted response bodies', async function () {
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      let calls = 0;
      const result = await client._retry(() => {
        calls++;
        if (calls < 3) {
          throw Object.assign(new TypeError('terminated'), { code: 'UND_ERR_SOCKET' });
        }
        return 'ok';
      });
      assert.strictEqual(result, 'ok');
      assert.strictEqual(calls, 3);
    });

    it('throws ScaniiError when raw transport errors exhaust retries', async function () {
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 2, 0);
      await assert.rejects(
        () => client._retry(() => {
          throw Object.assign(new TypeError('terminated'), { code: 'UND_ERR_SOCKET' });
        }),
        (e) => {
          assert.strictEqual(e.attempts, 2);
          assert.strictEqual(e.cause.code, 'UND_ERR_SOCKET');
          return true;
        }
      );
    });

    it('does not retry non-transport errors', async function () {
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 3, 0);
      let calls = 0;
      await assert.rejects(
        () => client._retry(() => {
          calls++;
          throw new TypeError('some bug');
        }),
        (e) => e instanceof TypeError && e.message === 'some bug'
      );
      assert.strictEqual(calls, 1);
    });

    it('stops retrying before the signed URL expires', async function () {
      const client = new scanii.ScaniiClient('foo', 'bar', ENDPOINT, 5, 0, { urlExpiresAt: Date.now() + 100 });
      let calls = 0;
      await assert.rejects(
        () => client._retry(() => {
          calls++;
          throw Object.assign(new TypeError('terminated'), { code: 'UND_ERR_SOCKET' });
        }),
        (e) => {
          assert.strictEqual(e.attempts, 1);
          return true;
        }
      );
      assert.strictEqual(calls, 1);
    });
  });
});

describe('interrupted response bodies', () => {
  // Node's native fetch surfaces a response whose stream dies mid-read as
  // TypeError('terminated') with the transport code on the cause, and
  // @scanii/core does not wrap that. This exercises the real error shape
  // end to end with a server that interrupts a 429 mid-body.
  let server;
  let endpoint;

  before(async function () {
    server = http.createServer((req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Content-Length': '100' });
      res.write('{"error":"rate');
      res.socket.destroy();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${server.address().port}`;
  });

  after(function () {
    server.close();
  });

  it('retries an interrupted 429 body instead of losing the submission', async function () {
    const client = new scanii.ScaniiClient('foo', 'bar', endpoint, 2, 0);
    await assert.rejects(
      () => client.fetch('https://acme.com', {}, 'https://acme.com/callback'),
      (e) => {
        assert.strictEqual(e.attempts, 2, 'both attempts should have been made');
        let current = e.cause;
        let foundTransportCode = false;
        for (let depth = 0; depth < 3 && current; depth++) {
          if (current.code) foundTransportCode = true;
          current = current.cause;
        }
        assert.ok(foundTransportCode, 'expected a transport code in the cause chain');
        return true;
      }
    );
  });
});
