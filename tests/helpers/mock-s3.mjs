// Preloaded with `node --import` by tests that run a pipeline script as a
// child process: R2 answers from MOCK_S3, a JSON file of { bucket: { key:
// upload time } }, two files a page, so no request leaves the machine. Every
// command is appended to MOCK_S3_LOG (one JSON line each: its name, its bucket
// and whether it can be stopped by a signal). Only listings are answered, any
// other command is an error, and the listings of the bucket MOCK_S3_DOWN names
// fail.
import fs from "node:fs";
import { S3Client } from "@aws-sdk/client-s3";

const buckets = JSON.parse(fs.readFileSync(process.env.MOCK_S3, "utf8"));

S3Client.prototype.send = async ({ constructor: { name }, input }, options) => {
  fs.appendFileSync(process.env.MOCK_S3_LOG, `${JSON.stringify({ name, bucket: input.Bucket, signal: options?.abortSignal instanceof AbortSignal })}\n`);
  if (name !== "ListObjectsV2Command") throw new Error(`mock-s3: unexpected ${name}`);
  if (input.Bucket === process.env.MOCK_S3_DOWN) throw new Error("connect ETIMEDOUT");
  const all = Object.entries(buckets[input.Bucket]).filter(([key]) => key.startsWith(input.Prefix ?? ""));
  const from = Number(input.ContinuationToken ?? 0);
  return {
    Contents: all.slice(from, from + 2).map(([Key, at]) => ({ Key, LastModified: new Date(at) })),
    IsTruncated: from + 2 < all.length,
    NextContinuationToken: String(from + 2),
  };
};
