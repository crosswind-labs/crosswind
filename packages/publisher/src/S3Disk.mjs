import { createHash } from "node:crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { objectKey, publicUrl } from "./paths.mjs";

/** S3-compatible storage; inject any SDK client implementing send(command). */
export class S3Disk {
  #client;
  #bucket;
  #url;
  #fetch;
  #attempts;
  constructor({
    bucket,
    url,
    client,
    clientConfig,
    fetch: fetcher = fetch,
    verifyAttempts = 4,
  }) {
    if (!bucket) throw new TypeError("An object-storage bucket is required.");
    publicUrl(url, "validation");
    if (
      !Number.isInteger(verifyAttempts) ||
      verifyAttempts < 1 ||
      verifyAttempts > 10
    )
      throw new TypeError("verifyAttempts must be 1–10.");
    this.#bucket = bucket;
    this.#url = url;
    this.#client = client ?? new S3Client(clientConfig ?? {});
    this.#fetch = fetcher;
    this.#attempts = verifyAttempts;
  }
  static make(options) {
    return new this(options);
  }
  url(key) {
    return publicUrl(this.#url, key);
  }
  async put(
    key,
    body,
    {
      contentType = "application/octet-stream",
      cacheControl = "public, max-age=31536000, immutable",
    } = {},
  ) {
    objectKey(key);
    const bytes = Buffer.from(body);
    await this.#client.send(
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
    // Verify the public delivery path, including a CDN's cached 404s, before a
    // manifest can reference it. A successful storage API PUT alone is insufficient.
    const expected = createHash("sha256").update(bytes).digest("hex");
    let failure;
    for (let attempt = 0; attempt < this.#attempts; attempt++) {
      try {
        const response = await this.#fetch(this.url(key), {
          signal: AbortSignal.timeout(15000),
          redirect: "error",
        });
        if (!response.ok)
          throw new Error(`Public asset returned HTTP ${response.status}.`);
        const hash = createHash("sha256");
        let receivedBytes = 0;
        for await (const chunk of response.body ?? []) {
          receivedBytes += chunk.length;
          if (receivedBytes > bytes.length)
            throw new Error("Public asset exceeds the uploaded object's size.");
          hash.update(chunk);
        }
        if (receivedBytes !== bytes.length || hash.digest("hex") !== expected)
          throw new Error(
            "Public asset bytes do not match the uploaded object.",
          );
        return { key, url: this.url(key) };
      } catch (error) {
        failure = error;
      }
      if (attempt + 1 < this.#attempts)
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
    throw new Error(
      "The uploaded asset is not available through its public URL; the manifest was not changed.",
      { cause: failure },
    );
  }
}
