# Scanii Lambda for Amazon S3

Scanii Lambda is a deployable AWS Serverless Application Repository application
that submits new Amazon S3 objects to [Scanii](https://scanii.com/) for content
analysis.

Use it when you want S3 uploads scanned for malware, unsafe language, NSFW
content, or other Scanii findings without writing your own Lambda integration.
The full deployment walkthrough is available in
[Analyze content stored on Amazon S3](https://docs.scanii.com/article/151-how-do-i-analyze-content-stored-on-amazon-s3).

## Deploy on AWS

[Open Scanii Lambda in the AWS Serverless Application Repository](https://serverlessrepo.aws.amazon.com/#/applications/arn:aws:serverlessrepo:us-east-1:484983087487:applications~UvaSoftware-Scanii-Lambda)
to deploy the published SAM application into your AWS account.

## What gets deployed

The application creates:

1. A submit Lambda function that receives S3 object-created events.
2. A callback Lambda function behind API Gateway that receives Scanii results.
3. An SQS queue that holds S3 events the submit function could not process
   after its retries, so failed submissions stay recoverable. See
   [When a submission fails](#when-a-submission-fails).
4. IAM permissions for the selected bucket so the functions can read objects,
   tag objects, and optionally delete objects with findings.

The submit function creates a short-lived signed S3 URL, sends that URL to
Scanii's async fetch API, and includes the callback URL. When Scanii finishes
processing the object, it calls the callback function. The callback verifies the
request metadata and runs the configured S3 actions.

Existing objects are not scanned automatically. Only object-created events sent
to the submit function are processed.

## Before deploying

Have these ready:

1. An existing S3 bucket to monitor.
2. A Scanii API key and secret.
3. The Scanii regional endpoint you want to use.
4. AWS permissions to create Lambda functions, API Gateway resources, IAM roles,
   and S3 event notifications.

Deploy the application in the same AWS Region as the S3 bucket you want to
monitor.

## Parameters

| Parameter | Required | Description |
|---|---:|---|
| `bucketName` | Yes | Existing S3 bucket to monitor. |
| `scaniiApiKey` | Yes | Your Scanii API key. |
| `scaniiApiSecret` | Yes | Your Scanii API secret. |
| `scaniiApiEndpoint` | Yes | Regional Scanii API host. The default is `api-us1.scanii.com`. Use the host only, without `https://`. See [Endpoints and regions](https://docs.scanii.com/article/161-endpoints-and-regions). |
| `actionTagObject` | No | Set to `true` to add Scanii result tags to processed objects. Default: `true`. |
| `actionDeleteObjectOnFinding` | No | Set to `true` to delete objects when Scanii reports findings. Default: `false`. |
| `submitReservedConcurrency` | No | Optional reserved concurrency for the submit function, to keep a bulk upload under your Scanii API rate limit. Leave empty for no limit. Note: reserved concurrency caps how many invocations run at the same time, it is not a requests-per-second limit, so even one invocation at a time can still make more than 10 API requests per second. |

For supported endpoint values, see
[Endpoints and regions](https://docs.scanii.com/article/161-endpoints-and-regions).

## Advanced configuration

The deployment parameters cover the standard customer-facing settings. The
Lambda functions also read environment variables for callback URL, retry, and
signed URL behavior. See [lib/config.js](lib/config.js) for the full list and
defaults before overriding those values.

## Required post-deploy step

After the stack finishes deploying, add an S3 trigger to the submit function.
The function name is:

```text
<stack-name>-Submit
```

In the Lambda console:

1. Open the submit function.
2. Choose **Add trigger**.
3. Select **S3**.
4. Select the bucket from `bucketName`.
5. Set the event type to **All object create events**.
6. Add optional prefix or suffix filters if you only want to scan part of the
   bucket.
7. Save the trigger.

New matching uploads will now be submitted to Scanii.

## When a submission fails

The submit function retries Scanii API rate limits (`429`), server errors, and
network failures, waiting for the server's `Retry-After` when it sends one, and
stops retrying before the function runs out of time. If an object still could
not be submitted, the function fails the invocation so Lambda's own asynchronous
retries apply. If every attempt fails, the original S3 event is delivered to the
`<stack-name>-submit-failures` SQS queue created by the application.

The queue only receives retryable failures that ran out of retries.
Non-retryable failures — bad or missing credentials, missing configuration, a
`400` from the API, a directory key — are logged and returned without reaching
the queue, so an empty queue is not proof that every submission succeeded.
Watch the submit function's CloudWatch logs as well.

The queue keeps messages for up to 14 days (the SQS maximum). Replay them within
that window:

1. Find the queue in the console (its URL is also a stack output,
   `SubmitFailuresQueueUrl`).
2. Each message is an invocation record: the original S3 event for the object
   that was not submitted sits under `requestPayload`. To retry an object,
   extract that event into `event.json` and invoke the submit function with
   it, or simply re-upload the object to the bucket so the S3 trigger generates
   a fresh event:

   ```bash
   aws lambda invoke --function-name <stack-name>-Submit \
     --payload fileb://event.json response.json
   ```

3. After replaying, check the submit function's logs for the Scanii submission
   ID before deleting the message from the queue.

Objects that are never replayed are never scanned, and the queue message
disappears after the retention window.

One caveat: the submit function addresses objects by bucket and key, so a
replay scans whatever the key holds at replay time. If the object was
overwritten during the retention window, the replacement is scanned instead of
the original (and with `actionDeleteObjectOnFinding`, the replacement is the
one deletion could remove). The same is true of the normal flow: Scanii fetches
the object after the submission, so an overwrite in between is scanned as the
new content. Replay failures promptly, and for long retention windows consider
bucket versioning.

## Actions

### Tag processed objects

When `actionTagObject` is `true`, the callback function preserves existing tags
and appends these tags:

| Tag | Value |
|---|---|
| `ScaniiId` | Scanii resource ID for the processed object. |
| `ScaniiFindings` | Space-separated Scanii findings, or `None` when there are no findings. |
| `ScaniiContentType` | Content type reported by Scanii. |

S3 tag values have length limits, so long finding values are truncated before
they are written.

### Delete objects with findings

When `actionDeleteObjectOnFinding` is `true`, the callback function deletes an
object if Scanii returns one or more findings.

Use this carefully. For a first production deployment, leave deletion disabled,
verify the tags and CloudWatch logs, and then enable deletion after you are
comfortable with the behavior.

For more detail on Scanii finding categories, see
[How do the different detection engines work?](https://docs.scanii.com/article/149-how-do-the-different-detection-engines-work).

## Verifying a deployment

1. Upload a new test object to the monitored bucket.
2. Check the submit function's CloudWatch logs for the Scanii submission ID.
3. Check the callback function's CloudWatch logs for the processing result.
4. If tagging is enabled, verify the S3 object tags.
5. If deletion is enabled and the object has findings, verify the object was
   deleted.

If nothing is submitted, confirm that the S3 trigger exists on
`<stack-name>-Submit`, uses the right bucket, and listens for object-created
events.

## Working with the source code

The application is written for the AWS Lambda Node.js 24 runtime.

Useful commands:

```bash
npm ci
npm test
make test
```

If you have the AWS SAM CLI installed, you can run the local API:

```bash
make run
```

And you can generate a sample S3 event for the submit function:

```bash
make run-submit-event
```

The Scanii API contract is published at
[https://scanii.github.io/openapi/v22/](https://scanii.github.io/openapi/v22/).
