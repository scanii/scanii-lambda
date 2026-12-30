# Changelog

All notable changes to `scanii-lambda` are documented here. Versions follow [SemVer](https://semver.org).

## [Unreleased]

## [3.2.0] — 2026-12-30

### Added

- The submit function now sends `User-Agent: scanii-lambda/{version}` (via
  `@scanii/core`'s `userAgent` option), so Scanii can tell its traffic apart
  from other Node.js clients.
- An SQS on-failure destination (`<stack-name>-submit-failures`, 14-day
  message retention) on the submit function. The S3 trigger is added in the
  console on the function itself (`$LATEST`), so the destination applies
  there, and objects that could not be submitted stay visible and replayable
  instead of vanishing. The README covers replay
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).
- An optional `submitReservedConcurrency` deployment parameter for the submit
  function's reserved concurrency. Reserved concurrency caps concurrent
  invocations, not requests per second
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).

### Changed

- The retry wrapper (`lib/client.js`) now retries only `429`, `5xx`, and
  network errors, and fails at once on other `4xx` such as a `400`, which
  previously cost ten requests per object. A `429` waits for the server's
  `Retry-After`; other retryable failures use exponential backoff with jitter
  instead of a random wait of up to 30 s. Retries stop before the function's
  remaining time runs out, using a deadline derived from the Lambda context
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).
- `@scanii/core` is updated from 1.5.1 to 1.5.2
  ([#133](https://github.com/scanii/scanii-lambda/pull/133)).

### Fixed

- When retries on a retryable error ran out, the S3 handler returned a `500`
  body instead of throwing. S3 invokes the function asynchronously, so a normal
  return counted as success: Lambda never retried and the object was never
  scanned, with nothing telling the customer. The handler now throws on
  exhausted retries so Lambda's asynchronous retries and the on-failure
  destination apply; non-retryable errors (a `400`, a directory key, missing
  config) are still logged and returned
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).
- The submit handler no longer logs the full presigned S3 URL, a working link
  to the customer's object for its whole lifetime. It logs the bucket and key
  instead ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).
- Retries now also cover interrupted response bodies: a stream that dies
  mid-read surfaces as a raw transport error instead of a `ScaniiError`, and
  previously fell through to the log-and-return path, losing the submission
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).
- Retries stop before the signed URL's configured lifetime runs out, instead
  of resubmitting an expired URL that Scanii accepts but then fails to fetch
  ([uvasoftware/sdks#13](https://github.com/uvasoftware/sdks/issues/13)).

## [3.1.2] — 2026-12-18

### Changed

- `@scanii/core` is updated from 1.5.0 to 1.5.1
  ([#127](https://github.com/scanii/scanii-lambda/pull/127)). 1.5.1 only drops
  the "v2.2 preview" label from two methods the lambda does not call; `fetch`
  and `retrieve` are unchanged.

### Security

- `minimatch` is held at 11.0.11 instead of 11.0.7 (CVE-2026-140006,
  CVE-2026-141514), and `glob` at 14.0.8 by a new override (CVE-2026-137196,
  CVE-2026-144291). Both are development dependencies (mocha, eslint) and do not
  run in the function, but they ship in the deployed package (see 3.0.3)
  ([#130](https://github.com/scanii/scanii-lambda/pull/130)).
- `cross-spawn` is updated from 7.0.6 to 7.1.1 for CVE-2026-137197,
  CVE-2026-137198, CVE-2026-137199
  ([#128](https://github.com/scanii/scanii-lambda/pull/128)).

## [3.1.1] — Tagging and delete-on-findings fix, security updates

### Fixed

- **Tagging, and delete-on-findings when tagging is on, failed on every callback
  in 3.0.3 and 3.1.0. Upgrade.** Those releases forced `fast-xml-parser` 5.7.0
  on the AWS SDK's S3 client, whose XML parser could not use it, so every S3
  response with an XML body failed to deserialize. `GetObjectTagging` failed, so
  `actionTagObject` (on by default) failed the callback, and with
  `actionDeleteObjectOnFinding` objects with findings were not deleted, because
  tagging runs first. S3's own error responses failed the same way. Submitting
  files for scanning was not affected. A new test runs the S3 client's real
  response parsing, which the mocked tests never did
  ([#125](https://github.com/scanii/scanii-lambda/pull/125)).
- `fast-xml-parser` is no longer in the function: `@aws-sdk/client-s3` and
  `@aws-sdk/s3-request-presigner` are updated from 3.1010.0 to 3.1166.0, whose
  XML handling (`@aws-sdk/xml-builder` 3.972.43) no longer depends on it. That
  fixes the above, clears CVE-2026-126066, and needs no major upgrade of
  `@nodable/entities`, which `fast-xml-parser`'s own fix (5.12.0) requires
  ([#125](https://github.com/scanii/scanii-lambda/pull/125)).
- `minimatch`, a development dependency, is held at 11.0.7 by an override for
  CVE-2026-118764, fixed only in 11: eslint, `@eslint/config-array`, glob and
  mocha in this tree still ask for 10. Tests and eslint pass on 11. It does not
  run in the function, but it ships in the deployed package (see 3.0.3)
  ([#125](https://github.com/scanii/scanii-lambda/pull/125)).

## [3.1.0] — Scanii SDK update

### Changed

- `@scanii/core`, the Scanii API client the submit handler uses, is updated
  from 1.1.0 to 1.5.0
  ([#121](https://github.com/scanii/scanii-lambda/pull/121)). The lambda calls
  only `fetch` and `retrieve`, which are unchanged; the SDK's new v2.2 methods
  (`retrieveTrace`, `processFromUrl`, `delete`, `deleteTrace`) and its
  `ScaniiTarget` constants are not used. SDK 1.3.0 deprecates the default
  latency-routed endpoint (`https://api.scanii.com`). The lambda does not rely
  on it: it always passes an explicit regional endpoint, from the
  `scaniiApiEndpoint` parameter (regional hosts only, default
  `api-us1.scanii.com`) or `API_ENDPOINT`, so no configuration change is
  needed.

### Fixed

- `serialize-javascript`, a development dependency pulled in by `mocha`, is
  updated from 7.1.2 to 7.1.3 for CVE-2026-115897
  ([#122](https://github.com/scanii/scanii-lambda/pull/122)). It does not run
  in the function, but it ships in the deployed package (see 3.0.3).

## [3.0.3] — Security updates

### Fixed

- `fast-xml-parser`, which the AWS SDK's S3 client uses to parse XML
  responses, is updated from 5.5.8 to 5.7.0 for CVE-2026-41650, and
  `fast-xml-builder` from 1.1.4 to 1.1.7 for CVE-2026-44665
  ([#114](https://github.com/scanii/scanii-lambda/pull/114)). Both run in the
  deployed function.
- Development tooling is updated: `brace-expansion` from 5.0.4 to 5.0.12, with
  its 2.x copy removed by the mocha upgrade (CVE-2026-102277, CVE-2026-13149);
  `flatted` from 3.4.1 to 3.4.2 (CVE-2026-33228); `js-yaml` from 4.1.1 to 4.3.2
  (CVE-2026-53550, CVE-2026-59869, CVE-2026-84375, GHSA-5p4m-2wfm-xmqj);
  `@humanfs/node` from 0.16.7 to 0.16.8 (GHSA-p498-v437-472g)
  ([#114](https://github.com/scanii/scanii-lambda/pull/114),
  [#115](https://github.com/scanii/scanii-lambda/pull/115)); and `mocha` from 11
  to 12, which brings `serialize-javascript` 7.1.2 (CVE-2026-34043)
  ([#117](https://github.com/scanii/scanii-lambda/pull/117)). None of these
  runs in the function, but `make build` installs development dependencies and
  `sam package` uploads the whole directory (`CodeUri: .`), so they were in the
  deployed package.

## [3.0.2] — Deployment README refresh

### Changed

- Rewrote the README around the AWS Serverless Application Repository customer
  deployment flow, including parameters, required post-deploy S3 trigger setup,
  result actions, and deployment verification.
- Moved the AWS deployment link into a prominent `Deploy on AWS` section and
  moved brittle endpoint enumeration out of the README in favor of the
  maintained endpoint documentation.
- Documented the advanced environment configuration defaults inline in
  `lib/config.js`.
- Corrected the SAM parameter defaults for `actionTagObject` and
  `actionDeleteObjectOnFinding` to use the documented and accepted `true` /
  `false` values.

## [3.0.1] — Node.js 24 handler compatibility

### Fixed

- `lib/s3-handler.js` and `lib/ag-handler.js` were `async` functions that still
  accepted a `callback` parameter and called `callback(null, response)`. AWS
  Lambda Node.js 24 removes support for callback-based handlers and rejects the
  shape at init time with `Runtime.CallbackHandlerDeprecated`, causing the
  v3.0.0 SAM stack to fail to start. Both handlers now use the supported
  `async (event, context) => { return response }` pattern. See [#110](https://github.com/scanii/scanii-lambda/issues/110).

### Tests / CI

- Added a `handler.length <= 2` assertion to each handler's unit test suite —
  catches any future regression to the callback shape on every PR.
- New `Lambda Node 24 runtime init smoke` CI job spins up each handler inside
  the official `public.ecr.aws/lambda/nodejs:24` image (Runtime Interface
  Emulator bundled) and POSTs an invocation. Fails on any `Runtime.*` errorType
  (`CallbackHandlerDeprecated`, `ImportModuleError`, `MalformedHandlerName`, …),
  which catches a broader class of runtime-init regressions than `node` alone.
- PR matrix narrowed to `ubuntu-latest` × Node 22/24. Lambda only ever runs on
  the Linux Lambda runtime — windows/macos runners produced no useful signal.
- Fixed a pre-existing silent test bug: `"should fail to process a directory"`
  used a fixture key with no trailing `/`, so the guard never triggered;
  assertions inside the (now removed) callback were silently swallowed by mocha.

---

## [3.0.0] — Port to `@scanii/core`, Node.js 24 runtime

### Changed

- Replaced the in-tree Scanii HTTP client with the published [`@scanii/core`](https://www.npmjs.com/package/@scanii/core)
  Node SDK. The Lambda is now a thin wrapper around the canonical client; bug
  fixes and new API surface flow in via dependency updates.
- SAM `template.yml` runtime bumped to `nodejs24.x`.

### Tests / CI

- New integration tests exercise the `@scanii/core` wrapper against scanii-cli.
- CI uses [`scanii/setup-cli-action`](https://github.com/scanii/setup-cli-action)
  for cross-platform scanii-cli bootstrap.
- Release workflow migrated to OIDC.
