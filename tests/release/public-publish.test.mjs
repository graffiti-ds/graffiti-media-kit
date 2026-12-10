/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies public npm publication eligibility, retry policies, immutable versions and
 * reconciliation of ambiguous publication failures without real registry writes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readVersion, releaseEligibility, verifyPublished } from "../../scripts/release/public-registry.mjs";
import { publishPublic } from "../../scripts/release/publish-public.mjs";
import { pkg } from "./helpers.mjs";

/** Creates a registry response representing an unpublished package version or missing tag. */
const missing = () => new Response(null, { status: 404 });

/** Creates representative npm registry metadata with configurable version and integrity. */
const metadata = (version = pkg.version, integrity = "sha512-test") => ({ ...pkg, version, dist: { integrity } });

/**
 * Creates a simulated public npm registry backed by an ordered sequence of responses.
 *
 * Each request consumes one response. Error instances simulate transport failures,
 * while Response objects represent successful or unsuccessful HTTP requests.
 *
 * Requested URLs and retry delays are recorded so tests can verify request ordering,
 * retry limits and exponential backoff without performing actual network operations.
 *
 * @param {...(Response | Error)} responses - Ordered simulated registry responses.
 * @returns {object} Request and delay functions together with their recorded calls.
 */
function registryResponses(...responses) {
  const urls = [];
  const delays = [];

  return {
    urls,
    delays,
    wait: async (delay) => delays.push(delay),

    request: async (url) => {
      urls.push(url);

      // Detect unexpected additional requests, including uncontrolled retries.
      assert.ok(responses.length, "Unexpected registry request");

      const response = responses.shift();

      if (response instanceof Error) throw response;

      return response;
    }
  };
}

// Verify publication eligibility against the exact package version and the latest tag.
// Existing versions and candidates older than latest must not be published again.
test("Public eligibility allows new stable versions, skips existing and older versions", async () => {
  const first = registryResponses(missing(), missing());

  assert.equal((await releaseEligibility(pkg, first)).status, "publish");

  // Verify correct URL encoding of scoped npm package names and lookup ordering.
  assert.deepEqual(first.urls, [
    "https://registry.npmjs.org/%40stuebersystems%2Fgraffiti-media-kit/0.2.0",
    "https://registry.npmjs.org/%40stuebersystems%2Fgraffiti-media-kit/latest"
  ]);

  assert.equal((await releaseEligibility(pkg, registryResponses(Response.json(metadata())))).status, "existing");

  assert.equal(
    (await releaseEligibility(pkg, registryResponses(missing(), Response.json(metadata("0.1.9"))))).status,
    "publish"
  );

  assert.equal(
    (await releaseEligibility(pkg, registryResponses(missing(), Response.json(metadata("0.3.0"))))).status,
    "older"
  );

  // Internal development versions are never eligible for public stable publication.
  await assert.rejects(releaseEligibility({ ...pkg, version: "0.2.0-dev.42" }), /stable version/);
});

// Registry lookups must recover from temporary failures without treating permanent
// errors or malformed metadata as evidence that a package version is unpublished.
test("Registry reads retry transport and transient HTTP errors, but fail closed otherwise", async () => {
  const transient = registryResponses(
    new Error("network"),
    new Response(null, { status: 429 }),
    new Response(null, { status: 503 }),
    Response.json(metadata())
  );

  // Verify the exact number of requests and the exponential backoff sequence.
  assert.deepEqual(await readVersion(pkg.name, pkg.version, transient), metadata());
  assert.equal(transient.urls.length, 4);
  assert.deepEqual(transient.delays, [1000, 2000, 4000]);

  // Authorization failures must terminate immediately without additional requests.
  const permanent = registryResponses(new Response(null, { status: 403 }));

  await assert.rejects(readVersion(pkg.name, pkg.version, permanent), /HTTP 403/);
  assert.equal(permanent.urls.length, 1);
  assert.deepEqual(permanent.delays, []);

  // A malformed successful response is not a transient transport failure.
  const invalidJson = registryResponses(new Response("not json"));

  await assert.rejects(readVersion(pkg.name, pkg.version, invalidJson), SyntaxError);
  assert.equal(invalidJson.urls.length, 1);
  assert.deepEqual(invalidJson.delays, []);

  // Persistent transient failures must eventually exhaust the retry limit.
  await assert.rejects(
    readVersion(
      pkg.name,
      pkg.version,
      registryResponses(...Array.from({ length: 4 }, () => new Response(null, { status: 503 })))
    ),
    /HTTP 503/
  );

  // Registry metadata must identify the exact requested package version.
  await assert.rejects(readVersion(pkg.name, pkg.version, registryResponses(Response.json({}))), /Unexpected/);

  await assert.rejects(
    readVersion(pkg.name, pkg.version, registryResponses(Response.json(metadata("0.3.0")))),
    /Unexpected/
  );
});

// Publication is confirmed only when both the exact package version and the latest tag
// reference the expected archive. Allow bounded polling for registry propagation.
test("Registry confirmation waits for propagation and checks both version and latest integrity", async () => {
  const candidate = { ...pkg, integrity: "sha512-test" };

  // Simulate delayed visibility of the published version, followed by delayed
  // propagation of the latest distribution tag.
  const propagation = registryResponses(
    missing(),
    Response.json(metadata()),
    Response.json(metadata("0.1.0")),
    Response.json(metadata()),
    Response.json(metadata())
  );

  await verifyPublished(candidate, propagation);
  assert.deepEqual(propagation.delays, [2000, 4000]);

  // Reject an archive whose integrity differs from the verified release candidate.
  await assert.rejects(
    verifyPublished(candidate, registryResponses(Response.json(metadata(pkg.version, "wrong")))),
    /integrity mismatch/
  );

  // The latest tag must also reference metadata with the expected archive integrity.
  await assert.rejects(
    verifyPublished(
      candidate,
      registryResponses(Response.json(metadata()), Response.json(metadata(pkg.version, "wrong")))
    ),
    /integrity mismatch/
  );

  // Detect another publication advancing the latest tag during confirmation.
  await assert.rejects(
    verifyPublished(candidate, registryResponses(Response.json(metadata()), Response.json(metadata("0.3.0")))),
    /advanced concurrently/
  );

  // Fail when the registry cannot confirm publication within the allowed attempts.
  await assert.rejects(
    verifyPublished(candidate, registryResponses(...Array.from({ length: 6 }, missing))),
    /not confirmed/
  );
});

// Verify that stale workflows, previously published versions and superseded releases
// cannot perform registry writes or trigger post-publication verification.
test("Public publishing never writes on stale, existing or older releases", async () => {
  const manifest = { ...pkg, integrity: "sha512-test" };
  const forbidden = () => assert.fail("Unexpected publication");
  const warnings = [];

  const base = {
    isCurrent: async () => true,
    publish: forbidden,
    verify: forbidden,
    warn: (warning) => warnings.push(warning)
  };

  assert.equal(await publishPublic(manifest, { ...base, isCurrent: async () => false, eligible: forbidden }), "stale");
  assert.equal(await publishPublic(manifest, { ...base, eligible: async () => ({ status: "older" }) }), "older");

  // An existing version with identical archive bytes is an expected no-op.
  assert.equal(
    await publishPublic(manifest, { ...base, eligible: async () => ({ status: "existing", metadata: metadata() }) }),
    "existing"
  );

  assert.equal(warnings.length, 0);

  // An existing version with different archive bytes must remain immutable.
  // Emit a warning indicating that a new package version may be required.
  assert.equal(
    await publishPublic(manifest, {
      ...base,
      eligible: async () => ({ status: "existing", metadata: metadata(pkg.version, "different") })
    }),
    "existing"
  );

  assert.equal(warnings.length, 1);

  // Simulate main advancing during eligibility checks. The second revision check
  // must prevent publication even though the candidate was initially eligible.
  let checks = 0;

  assert.equal(
    await publishPublic(manifest, {
      ...base,
      isCurrent: async () => ++checks === 1,
      eligible: async () => ({ status: "publish" })
    }),
    "stale"
  );
});

// A successful npm exit code is sufficient: never wait for registry propagation on success.
test("Successful public publication performs one write without registry confirmation", async () => {
  const manifest = { ...pkg, integrity: "sha512-test" };
  let writes = 0;

  assert.equal(
    await publishPublic(manifest, {
      eligible: async () => ({ status: "publish" }),
      isCurrent: async () => true,
      publish: async () => {
        writes++;
      },
      verify: () => assert.fail("Unexpected registry confirmation after successful publication"),
      warn: () => assert.fail("Unexpected publication warning")
    }),
    "published"
  );
  assert.equal(writes, 1);
});

// A failed npm response is reconciled through read-only metadata checks, never another write.
test("Public publication reconciles ambiguous failures without retrying writes", async () => {
  const manifest = { ...pkg, integrity: "sha512-test" };
  const failure = new Error("lost response");
  const verificationFailure = new Error("not found");
  const warnings = [];
  let writes = 0;
  let verifications = 0;

  const base = {
    eligible: async () => ({ status: "publish" }),
    isCurrent: async () => true,
    publish: async () => {
      writes++;
      throw failure;
    },
    verify: async (value) => {
      verifications++;
      assert.equal(value, manifest);
    },
    warn: (warning) => warnings.push(warning)
  };

  // Registry metadata may confirm a committed write despite the failed npm response.
  assert.equal(await publishPublic(manifest, base), "published");
  assert.equal(writes, 1);
  assert.equal(verifications, 1);
  assert.equal(warnings.length, 1);

  // Preserve both failures when registry metadata cannot confirm publication.
  await assert.rejects(
    publishPublic(manifest, {
      ...base,
      verify: async () => {
        verifications++;
        throw verificationFailure;
      }
    }),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /could not be confirmed/);
      assert.deepEqual(error.errors, [failure, verificationFailure]);
      return true;
    }
  );

  assert.equal(writes, 2);
  assert.equal(verifications, 2);
  assert.equal(warnings.length, 1);
});
