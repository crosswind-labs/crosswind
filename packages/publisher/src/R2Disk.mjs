import { S3Disk } from "./S3Disk.mjs";

/** R2 is an S3-compatible disk with Cloudflare's endpoint and region defaults. */
export class R2Disk extends S3Disk {
  constructor({
    accountId,
    accessKeyId,
    secretAccessKey,
    endpoint,
    ...options
  }) {
    if (
      !options.client &&
      (!/^[a-f0-9]{32}$/i.test(accountId ?? "") ||
        !accessKeyId ||
        !secretAccessKey)
    ) {
      throw new TypeError(
        "R2 requires an account ID, access key ID and secret access key.",
      );
    }
    super({
      ...options,
      clientConfig: {
        region: "auto",
        endpoint: endpoint ?? `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId, secretAccessKey },
        requestChecksumCalculation: "WHEN_REQUIRED",
        ...options.clientConfig,
      },
    });
  }
}
