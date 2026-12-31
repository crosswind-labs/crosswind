import { open, unlink } from "node:fs/promises";
import path from "node:path";
import { CloudError } from "@crosswindcss/cloud";

export async function operatorCommand({ client, command, action, id, v, directory, print }) {
  if (command === "identity" && action === "list") {
    if (v.before && !/^[a-f0-9]{64}$/.test(v.before)) throw new CloudError("INVALID_CURSOR");
    print(await client.scoped(`/identities${v.before ? `?before=${encodeURIComponent(v.before)}` : ""}`));
    return;
  }
  if (command === "identity" && action === "vercel") {
    if (!v.team || !v.project || !v["team-id"] || !v["project-id"] || !v["vercel-environment"])
      throw new CloudError("WORKLOAD_IDENTITY_FIELDS_REQUIRED");
    print(await client.scoped("/identities/vercel", { method: "POST", body: {
      team: v.team, project: v.project, teamId: v["team-id"], projectId: v["project-id"], environment: v["vercel-environment"],
    } }));
    return;
  }
  if (command === "identity" && action === "revoke" && /^[a-f0-9]{64}$/.test(id ?? "")) {
    print(await client.scoped(`/identities/${id}`, { method: "DELETE" }));
    return;
  }
  if (command === "token" && action === "monitor") {
    let before, enrolled = 0;
    const seen = new Set();
    for (let pages = 0; ; pages++) {
      if (pages >= 1000) throw new CloudError("CREDENTIAL_HISTORY_TOO_LARGE");
      const result = await client.scoped("/credentials/monitor", { method: "POST", body: before ? { before } : {} });
      if (!Number.isSafeInteger(result.enrolled) || result.enrolled < 0) throw new CloudError("INVALID_CREDENTIAL_RESPONSE");
      enrolled += result.enrolled;
      if (!result.nextCursor) break;
      if (!/^[a-f0-9]{32}$/.test(result.nextCursor) || seen.has(result.nextCursor)) throw new CloudError("INVALID_CREDENTIAL_CURSOR");
      seen.add(result.nextCursor);
      before = result.nextCursor;
    }
    print({ enrolled });
    return;
  }
  if (command === "token" && action === "list") {
    if (v.before && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(v.before))
      throw new CloudError("INVALID_CURSOR");
    print(await client.scoped(`/credentials${v.before ? `?before=${encodeURIComponent(v.before)}` : ""}`));
    return;
  }
  if (command === "token" && action === "check") {
    const days = Number(v.days ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new CloudError("INVALID_CREDENTIAL_WARNING_WINDOW");
    const now = Date.now(), deadline = now + days * 86400_000;
    const expiring = [], seen = new Set();
    let before;
    for (let pages = 0; ; pages++) {
      if (pages >= 1000) throw new CloudError("CREDENTIAL_HISTORY_TOO_LARGE");
      const page = await client.scoped(`/credentials${before ? `?before=${encodeURIComponent(before)}` : ""}`);
      if (!Array.isArray(page.items)) throw new CloudError("INVALID_CREDENTIAL_RESPONSE");
      for (const item of page.items) {
        if ((item.expires !== null && (typeof item.expires !== "number" || !Number.isFinite(item.expires))) || !/^[a-f0-9]{32}$/.test(item.tokenId ?? ""))
          throw new CloudError("INVALID_CREDENTIAL_RESPONSE");
        if (!item.revoked && item.expires !== null && item.expires <= deadline)
          expiring.push({ tokenId: item.tokenId, label: item.label, permissions: item.permissions, expiresAt: item.expires, expired: item.expires <= now });
      }
      if (!page.nextCursor) break;
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(page.nextCursor) || seen.has(page.nextCursor))
        throw new CloudError("INVALID_CREDENTIAL_CURSOR");
      seen.add(page.nextCursor);
      before = page.nextCursor;
    }
    print({ ok: expiring.length === 0, withinDays: days, expiring });
    if (expiring.length) process.exitCode = 1;
    return;
  }
  if (command === "token" && action === "create") {
    if (
      !["read", "content", "release"].includes(v.permission) ||
      !v.label ||
      !v.output ||
      (v["never-expires"] && v.days !== undefined)
    )
      throw new CloudError("TOKEN_FIELDS_REQUIRED");
    const file = path.resolve(directory, v.output);
    const handle = await open(file, "wx", 0o600);
    let result;
    try {
      result = await client.scoped("/credentials", {
        method: "POST",
        body: {
          permissions: [v.permission],
          label: v.label,
          ...(v["never-expires"] ? { neverExpires: true } : { lifetimeDays: Number(v.days ?? 90) }),
        },
      });
      if (
        !/^cw_[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/.test(result.token ?? "") ||
        !/^[a-f0-9]{32}$/.test(result.tokenId ?? "")
      )
        throw new CloudError("INVALID_CREDENTIAL_RESPONSE");
      await handle.writeFile(result.token + "\n");
      await handle.sync();
      print({
        tokenId: result.tokenId,
        expiresAt: result.expiresAt,
        file,
      });
    } catch (error) {
      if (/^[a-f0-9]{32}$/.test(result?.tokenId ?? ""))
        await client
          .scoped(`/credentials/${result.tokenId}`, { method: "DELETE" })
          .catch(() => {});
      await unlink(file).catch(() => {});
      throw error;
    } finally {
      await handle.close();
    }
    return;
  }
  if (
    command === "token" &&
    action === "revoke" &&
    /^[a-f0-9]{32}$/.test(id ?? "")
  ) {
    print(await client.scoped(`/credentials/${id}`, { method: "DELETE" }));
    return;
  }
  throw new CloudError("UNKNOWN_COMMAND");
}
