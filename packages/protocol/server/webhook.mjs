import { createHmac, timingSafeEqual } from "node:crypto";

/** Check the exact bytes before decoding a Host v1 notification. */
export function verifyWebhook({
  body,
  timestamp,
  signature,
  secret,
  now = Date.now(),
}) {
  if (
    !secret ||
    !Number.isFinite(now) ||
    typeof timestamp !== "string" ||
    !/^\d{1,12}$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !(typeof body === "string" || body instanceof Uint8Array)
  )
    return false;
  const expected = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(body)
    .digest();
  return timingSafeEqual(Buffer.from(signature, "hex"), expected);
}
