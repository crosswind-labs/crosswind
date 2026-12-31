import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { parseCompilerArtifact } from "@crosswindcss/protocol";

export const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
/** Identify the portable inputs, without scanner timestamps or file metadata. */
export function compilerRelease(value) {
  const stable = (input) =>
    Array.isArray(input)
      ? input.map(stable)
      : input && typeof input === "object"
        ? Object.fromEntries(
            Object.keys(input)
              .sort()
              .map((key) => [key, stable(input[key])]),
          )
        : input;
  const { release: _release, ...inputs } = value;
  return digest(JSON.stringify(stable(inputs))).slice(0, 24);
}
export const validatePackage = parseCompilerArtifact;

export class LocalArtifactStore {
  constructor(root) {
    this.root = path.resolve(root);
  }
  async put(value) {
    validatePackage(value);
    const bytes = Buffer.from(JSON.stringify(value));
    const hash = digest(bytes);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.root, `${hash}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, path.join(this.root, `${hash}.json`));
    } finally {
      await rm(temporary, { force: true });
    }
    return { hash, key: `${hash}.json` };
  }
  async get(key, hash) {
    if (key !== `${hash}.json` || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("Invalid compiler package key.");
    const bytes = await readFile(path.join(this.root, key));
    if (digest(bytes) !== hash)
      throw new Error("Compiler package integrity check failed.");
    return validatePackage(JSON.parse(bytes));
  }
}
export class S3ArtifactStore {
  constructor({ client, bucket, prefix = "compiler-packages" }) {
    Object.assign(this, { client, bucket, prefix });
  }
  async put(value) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const bytes = Buffer.from(JSON.stringify(validatePackage(value)));
    const hash = digest(bytes),
      key = `${this.prefix}/${hash}.json`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: "application/json",
      }),
    );
    return { hash, key };
  }
  async get(key, hash) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    if (!/^[a-f0-9]{64}$/.test(hash) || key !== `${this.prefix}/${hash}.json`)
      throw new Error("Invalid compiler package key.");
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    if (digest(bytes) !== hash)
      throw new Error("Compiler package integrity check failed.");
    return validatePackage(JSON.parse(bytes));
  }
}
