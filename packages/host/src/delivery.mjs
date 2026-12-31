/** A published asset and a receiver acknowledgement are separate facts. */
export function deliveryFor(job, urls) {
  const required = typeof urls === "string" ? JSON.parse(urls) : urls;
  const receipts = new Set(job.manifest ? job.notifications : []);
  const acknowledged = required.filter((url) => receipts.has(url));
  const outstanding = required.filter((url) => !receipts.has(url));
  let status = "pending";
  if (!required.length) status = "not_configured";
  else if (!outstanding.length) status = "acknowledged";
  else if (job.status === "failed" && job.manifest) status = "failed";
  else if (["superseded", "succeeded", "failed"].includes(job.status))
    status = "unverified"; // Older jobs could succeed without any receipts.
  return { status, acknowledged, outstanding };
}

export function samePublication(stored, expected) {
  return (
    Boolean(stored && expected) &&
    ["site", "release", "hash", "cssUrl", "bytes", "contentRevision"].every(
      (key) => stored[key] === expected[key],
    )
  );
}
