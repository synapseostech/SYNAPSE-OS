import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  createObjectStore,
  importObjectStoreConfig,
  parseListPage,
  presignUrl,
  signHeaders,
  uriEncode,
} from "./object-store.ts"

// The worked examples in AWS's "Signature Version 4 for Amazon S3" docs.
const AWS = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
}
const AT = new Date("2013-05-24T00:00:00Z")

describe("SigV4", () => {
  it("matches AWS's presigned GET example", () => {
    const url = presignUrl(AWS, "GET", new URL("https://examplebucket.s3.amazonaws.com/test.txt"), 86400, AT)
    assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/)
    assert.match(url, /X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request/)
  })

  it("matches AWS's header-signed GET-with-range example", () => {
    const headers = signHeaders(
      AWS,
      "GET",
      new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      { range: "bytes=0-9" },
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      AT,
    )
    assert.equal(
      headers.authorization,
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    )
  })

  it("matches AWS's header-signed PUT example", () => {
    const headers = signHeaders(
      AWS,
      "PUT",
      new URL(`https://examplebucket.s3.amazonaws.com/${uriEncode("test$file.text", true)}`),
      { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      AT,
    )
    assert.match(headers.authorization ?? "", /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/)
  })

  it("encodes keys like S3 does", () => {
    assert.equal(uriEncode("a b/c+d~é", true), "a%20b/c%2Bd~%C3%A9")
    assert.equal(uriEncode("a/b"), "a%2Fb")
  })
})

describe("ListObjectsV2", () => {
  it("reads objects and the continuation token", () => {
    const page = parseListPage(`<ListBucketResult><IsTruncated>true</IsTruncated>
      <Contents><Key>tenants/a/imports/b/plan.json</Key><LastModified>2026-12-01T10:00:00.000Z</LastModified><Size>120</Size></Contents>
      <Contents><Key>tenants/a/imports/b/x &amp; y.xml</Key><LastModified>2026-12-02T10:00:00.000Z</LastModified><Size>7</Size></Contents>
      <NextContinuationToken>tok&amp;1</NextContinuationToken></ListBucketResult>`)
    assert.deepEqual(page.objects.map((o) => [o.key, o.size]), [
      ["tenants/a/imports/b/plan.json", 120],
      ["tenants/a/imports/b/x & y.xml", 7],
    ])
    assert.equal(page.next, "tok&1")
  })

  it("stops when not truncated", () => {
    assert.equal(parseListPage("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>").next, null)
  })
})

describe("object store", () => {
  const config = {
    endpoint: "https://ns.compat.objectstorage.af-johannesburg-1.oraclecloud.com",
    region: "af-johannesburg-1",
    accessKeyId: "id",
    secretAccessKey: "secret",
    bucket: "synapse-imports",
  }

  it("uses path-style URLs and treats a 404 as missing", async () => {
    const calls: string[] = []
    const store = createObjectStore(config, (async (input: URL | RequestInfo, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(input)}`)
      return new Response(null, { status: 404 })
    }) as typeof fetch)
    assert.equal(await store.get("tenants/t/imports/s/plan.json"), null)
    assert.equal(calls[0], "GET https://ns.compat.objectstorage.af-johannesburg-1.oraclecloud.com/synapse-imports/tenants/t/imports/s/plan.json")
    assert.equal(await store.remove(["a", "b"]), 0)
  })

  it("refuses keys that climb out of the bucket", () => {
    const store = createObjectStore(config, fetch)
    assert.throws(() => store.presignPut("../x"), /OBJECT_KEY_INVALID/)
    assert.throws(() => store.presignPut("/x"), /OBJECT_KEY_INVALID/)
  })

  it("presigns a PUT the browser can use", () => {
    const url = new URL(createObjectStore(config, fetch).presignPut("tenants/t/imports/s/uploads/u.xml", 600))
    assert.equal(url.pathname, "/synapse-imports/tenants/t/imports/s/uploads/u.xml")
    assert.equal(url.searchParams.get("X-Amz-Expires"), "600")
    assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host")
  })

  it("is off unless every setting is present", () => {
    assert.equal(importObjectStoreConfig({}), null)
    assert.equal(
      importObjectStoreConfig({ OCI_S3_ENDPOINT: config.endpoint, OCI_S3_REGION: config.region, OCI_S3_ACCESS_KEY_ID: "id" }),
      null,
    )
    assert.equal(
      importObjectStoreConfig({
        OCI_S3_ENDPOINT: config.endpoint,
        OCI_S3_REGION: config.region,
        OCI_S3_ACCESS_KEY_ID: "id",
        OCI_S3_SECRET_ACCESS_KEY: "s",
      })?.bucket,
      "synapse-imports",
    )
  })
})
