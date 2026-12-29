const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const assert = require('assert');
const qs = require('querystring');
const CONFIG = require('./config').CONFIG;
const utils = require('./utils');
const scanii = require('./client');
const pkg = require('../package.json');

const s3Client = new S3Client({});


/**
 * Handles events from S3 and submits object for processing
 * @param event {Object} S3 event to be processed
 * @param context the AWS lambda context
 */
exports.handler = async (event, context) => {

  try {
    console.log(`handling s3 event using ${pkg.name}/v${pkg.version}`);

    // pre-flight checks:
    assert.ok(CONFIG.CALLBACK_URL !== null, "api callback url cannot be null");
    assert.ok(CONFIG.KEY !== null, "api key cannot be null");
    assert.ok(CONFIG.SECRET !== null, "api secret cannot be null");

    // Retries must stop before the function runs out of time, so hand the
    // client a deadline derived from the remaining invocation time, and the
    // signed URL's expiry so a retry never submits an expired URL.
    let deadline;
    if (context && typeof context.getRemainingTimeInMillis === 'function') {
      deadline = Date.now() + context.getRemainingTimeInMillis();
    }
    const urlLifetime = Number(CONFIG.SIGNED_URL_DURATION) * 1000;
    const urlExpiresAt = Number.isFinite(urlLifetime) ? Date.now() + urlLifetime : undefined;
    const scaniiClient = new scanii.ScaniiClient(CONFIG.KEY, CONFIG.SECRET, `https://${CONFIG.API_ENDPOINT}`, CONFIG.MAX_ATTEMPTS, CONFIG.MAX_ATTEMPT_DELAY_MSEC, { deadline, urlExpiresAt });

    // Get the object from the event and show its content type
    const bucket = event.Records[0].s3.bucket.name;

    // see https://forums.aws.amazon.com/thread.jspa?threadID=215813
    const key = Object.keys(qs.decode(event.Records[0].s3.object.key))[0];

    // sanity checks
    assert(bucket !== undefined, "bucket not present in s3 event");
    assert(key !== undefined, "key not present in s3 event");
    assert(key.endsWith('/') !== true, "cannot process directory");

    console.log('processing ' + utils.internalId(bucket, key));

    // creating signed url for processing - permissions are only checked at execution time
    const url = await exports._getSignedUrl(
      s3Client,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: CONFIG.SIGNED_URL_DURATION }
    );
    // Never log the signed URL itself: it is a working link to the customer's
    // object for its whole lifetime.
    console.log('created signed url for ' + utils.internalId(bucket, key));

    console.log('submitting content for processing');
    // signing request
    const signature = utils.generateSignature(bucket, key);
    console.log('using signature ' + signature);

    const metadata = {
      "signature": signature,
      "bucket": bucket,
      "key": key
    };

    const submitResult = await scaniiClient.fetch(url, metadata, CONFIG.CALLBACK_URL);
    assert.ok(submitResult.id !== undefined, "invalid response from server");
    assert.ok(submitResult.resourceLocation !== undefined, "invalid response from server, no response received");
    console.log(`contents submitted for processing with id: ${submitResult.id} and location: ${submitResult.resourceLocation}`);

    return {
      "statusCode": 200,
      "headers": {
        "Content-Type": "application/json"
      },
      "body": JSON.stringify({status: "OK"}, null, 2)
    };
  } catch (error) {
    console.error(error, error.stack); // an error occurred
    if (error instanceof scanii.ScaniiError) {
      // Retries on a retryable failure ran out: throw so Lambda's own
      // asynchronous invocation retries apply and, if those run out too, the
      // on-failure destination keeps the event. Returning a body here would
      // count as success and silently drop the object.
      throw error;
    }
    // Non-retryable failure (bad event, missing config, 4xx from the API):
    // logging and returning is right; retrying would not change the outcome.
    return {
      "statusCode": 500,
      "headers": {
        "Content-Type": "application/json"
      },
      "body": JSON.stringify({status: error.message}, null, 2)
    };
  }
};

exports._getSignedUrl = getSignedUrl;
