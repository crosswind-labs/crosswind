import { open } from "node:fs/promises";
import path from "node:path";
import { CloudError } from "@crosswindcss/cloud";
import { waitForPublication } from "./publication.mjs";

async function inputBytes(file, limit, directory) {
  if (!file) throw new CloudError("FILE_REQUIRED");
  const handle = await open(
    path.resolve(directory ?? process.cwd(), file),
    "r",
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit)
      throw new CloudError("INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR");
    // Bound the read even if another process appends to the file after stat.
    const bytes = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await handle.read(bytes, size, bytes.length - size, null);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    if (size > limit || size !== info.size)
      throw new CloudError("INPUT_CHANGED_DURING_READ");
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}
export async function publicationCommand({ client, command, action, id, v, directory, print, timeout }) {
  const watch = async (jobId, release) => {
    const job = await waitForPublication(client, {
      jobId,
      release,
      timeoutMs: timeout * 1000,
      onPhase: v.json
        ? undefined
        : (id, phase) => console.error(`${id} · ${phase}`),
    });
    if (job.status !== "published") process.exitCode = 1;
    return job;
  };
  async function finishActivation(result, release, activation) {
    if (!Array.isArray(activation?.jobs) || activation.jobs.length > 1)
      throw new CloudError("INVALID_ACTIVATION_RESPONSE", 502);
    const job = await watch(activation.jobs[0], release);
    return {
      ...result,
      publication: {
        status: job.status,
        ...(job.id ? { jobId: job.id } : {}),
        ...(job.manifest ? { manifest: job.manifest } : {}),
        ...(job.error ? { error: job.error } : {}),
      },
    };
  }
  if (command === "publish") {
    const bytes = await inputBytes(v.file, 32 * 1024 * 1024, directory);
    const result = await client.publishRelease(bytes, { activate: v.activate });
    print(
      v.wait
        ? await finishActivation(result, result.release, result.activation)
        : result,
    );
    return;
  }
  if (command === "snapshot") {
    const bytes = await inputBytes(v.file, 4 * 1024 * 1024, directory);
    print(await client.pushSnapshot(bytes, Number(v.sequence)));
    return;
  }
  if (command === "event") {
    const sequence = Number(v.sequence);
    if (!Number.isSafeInteger(sequence) || sequence < 1)
      throw new CloudError("MONOTONIC_SEQUENCE_REQUIRED");
    print(
      await client.scoped("/events", { method: "POST", body: { sequence } }),
    );
    return;
  }
  if (command === "retirement-policy") {
    if (action === "get") print(await client.retirementPolicy());
    else if (action === "set") {
      const keep = v.keep === "manual" ? null : Number(v.keep);
      if (v.keep !== "manual" && (!Number.isInteger(keep) || keep < 1 || keep > 4)) throw new CloudError("INVALID_RELEASE_POLICY");
      const previewReceivers = v["preview-receivers-file"] ? JSON.parse((await inputBytes(v["preview-receivers-file"], 16384, directory)).toString("utf8")) : undefined;
      print(await client.configureRetirementPolicy({ keep, ...(v.primary ? { primary: v.primary } : {}), retained: v.retain ? v.retain.split(",") : [], ...(previewReceivers ? { previewReceivers } : {}) }));
    } else throw new CloudError("INVALID_RELEASE_POLICY_ACTION");
    return;
  }
  if (command === "cutover") {
    print(await client.cutover(id, action, v.operation));
    return;
  }
  if (["activate", "retire", "rollback", "manifest"].includes(command)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(action ?? ""))
      throw new CloudError("RELEASE_REQUIRED");
    if (command === "rollback") {
      let policy;
      try { policy = await client.retirementPolicy(); }
      catch (error) { if (error.status !== 404) throw error; }
      if (policy?.keep != null) {
        const activation = await client.scoped(`/releases/${action}/activate`, {
          method: "POST", body: v["notification-url"] !== undefined ? { notificationUrl: v["notification-url"] } : {},
        });
        print({ prepared: true, release: action, activation, next: "Wait for the latest stylesheet, begin a cutover, switch the frontend to the rollback deployment, then complete the cutover." });
        return;
      }
    }
    const result = await client.scoped(
      command === "manifest"
        ? `/manifests/${action}`
        : `/releases/${action}/${command === "retire" ? "retire" : "activate"}`,
      command === "manifest"
        ? {}
        : {
            method: "POST",
            body: {
              ...(command === "rollback" ? { exclusive: true } : {}),
              ...(v["notification-url"] !== undefined && command !== "retire"
                ? { notificationUrl: v["notification-url"] }
                : {}),
            },
          },
    );
    print(v.wait ? await finishActivation(result, action, result) : result);
    return;
  }
  if (command === "jobs") {
    if (v.before && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(v.before))
      throw new CloudError("INVALID_CURSOR");
    print(
      await client.scoped(
        `/jobs${v.before ? `?before=${encodeURIComponent(v.before)}` : ""}`,
      ),
    );
    return;
  }
  if (["job", "attempts", "notify"].includes(command)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(action ?? ""))
      throw new CloudError("JOB_REQUIRED");
    if (v.wait) {
      print(await watch(action));
      return;
    }
    const suffix =
      command === "job" ? "" : command === "attempts" ? "/attempts" : "/notify";
    print(
      await client.scoped(
        `/jobs/${action}${suffix}`,
        command === "notify" ? { method: "POST", body: {} } : {},
      ),
    );
    return;
  }
  throw new CloudError("UNKNOWN_COMMAND");
}
