export const id = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
export const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const count = (n) => Number.isSafeInteger(n) && n >= 0;
export const positive = (n) => count(n) && n > 0;
export const timestamp = (n) => count(n) && n <= 8_640_000_000_000_000;

function safeOrigin(value) {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

// Never copy raw endpoint paths, job errors or upstream response bodies to CI logs.
export function checkProgress(check) {
  if (!check || typeof check !== "object" || Array.isArray(check)) return;
  const {
    status,
    code,
    at,
    release,
    generation,
    jobId,
    publication,
    hash,
    sourceSequence,
    documentCount,
  } = check;
  const result = {
    status: ["pending", "stale", "failed", "passed"].includes(status) ? status : "unverified",
    ...(timestamp(at) && { at }),
    ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(code) && { code }),
    ...(id(release) && { release }),
    ...(count(generation) && { generation }),
    ...(id(jobId) && { jobId }),
    ...(positive(publication) && { publication }),
    ...(digest(hash) && { hash }),
    ...(positive(sourceSequence) && { sourceSequence }),
    ...(count(documentCount) && { documentCount }),
  };
  if (
    typeof check.target === "string" &&
    check.target.length <= 2048 &&
    !/[?#]/.test(check.target)
  ) {
    try {
      const target = new URL(check.target);
      if (
        ["https:", "http:"].includes(target.protocol) &&
        safeOrigin(target.origin) &&
        !target.username &&
        !target.password
      )
        result.target = target.href;
    } catch {
      // Never forward an unparseable value as the target.
    }
  }
  return result;
}

export function deliveryProgress(delivery) {
  if (
    !id(delivery?.release) ||
    !count(delivery.generation) ||
    (delivery.jobId !== undefined && !id(delivery.jobId)) ||
    (delivery.publication !== undefined && !positive(delivery.publication)) ||
    !count(delivery.required) ||
    !count(delivery.delivered) ||
    !Array.isArray(delivery.receivers) ||
    delivery.receivers.length !== delivery.required
  )
    return;
  const receivers = [];
  const ids = new Set();
  for (const item of delivery.receivers) {
    if (
      !digest(item?.id) ||
      ids.has(item.id) ||
      !safeOrigin(item.origin) ||
      !["default", "release", "preview"].includes(item.kind) ||
      !["pending", "failed", "delivered"].includes(item.status) ||
      !count(item.attempts) ||
      (item.status === "pending"
        ? item.attempts !== 0 || item.at !== undefined
        : !item.attempts || !timestamp(item.at)) ||
      (item.status !== "failed" && item.code !== undefined)
    )
      return;
    ids.add(item.id);
    const { id, kind, origin, status, attempts, at, code } = item;
    receivers.push({
      id,
      kind,
      origin,
      status,
      attempts,
      ...(timestamp(at) && { at }),
      ...([
        "RECEIVER_UNREACHABLE",
        "RECEIVER_NOT_FOUND",
        "RECEIVER_REJECTED",
        "RECEIVER_ACK_MISMATCH",
        "RECEIVER_SIGNING_FAILED",
      ].includes(code) && { code }),
    });
  }
  const { release, generation, jobId, publication, required, delivered } = delivery;
  if (receivers.filter((item) => item.status === "delivered").length !== delivered) return;
  return { release, generation, jobId, publication, required, delivered, receivers };
}
