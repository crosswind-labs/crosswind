import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { CloudError, scopePath, serviceUrl } from "@crosswindcss/cloud";

async function ask(question, fallback) {
  if (!process.stdin.isTTY) throw new CloudError("EXPLICIT_CHOICE_REQUIRED");
  const readline = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return (
      (
        await readline.question(
          `${question}${fallback ? ` [${fallback}]` : ""}: `,
        )
      ).trim() || fallback
    );
  } finally {
    readline.close();
  }
}
async function choose(items, label) {
  if (!items.length)
    throw new CloudError(
      "NO_PROJECT_ACCESS: create a project in the dashboard",
    );
  items.forEach((item, index) =>
    console.error(`  ${index + 1}. ${item.label}`),
  );
  const answer = await ask(label);
  const selected = items[Number(answer) - 1];
  if (!selected) throw new CloudError("INVALID_SELECTION");
  return selected.value;
}
export async function loadBinding(directory) {
  try {
    const file = path.join(directory, "crosswind.cloud.json"),
      info = await stat(file);
    if (!info.isFile() || info.size > 16384)
      throw new CloudError("INVALID_PROJECT_BINDING");
    const binding = JSON.parse(await readFile(file, "utf8"));
    if (
      binding.version !== 1 ||
      Object.keys(binding).some(
        (k) => !["version", "apiUrl", "dashboardUrl", "scope"].includes(k),
      )
    )
      throw new CloudError("INVALID_PROJECT_BINDING");
    scopePath(binding.scope);
    serviceUrl(binding.apiUrl);
    return binding;
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}
export const parseScope = (value) => {
  const parts = value.split("/");
  if (parts.length !== 3) throw new CloudError("INVALID_SCOPE");
  const scope = { org: parts[0], site: parts[1], environment: parts[2] };
  scopePath(scope);
  return scope;
};
export async function projectCommand({ client, command, action, id, v, directory, print, apiUrl, dashboardUrl }) {
  if (command === "whoami") {
    print(await client.request("/v1/me"));
    return;
  }
  if (command === "sessions") {
    print(
      action === "revoke" && /^[a-f0-9]{32}$/.test(id ?? "")
        ? await client.request(`/v1/cli/sessions/${id}`, { method: "DELETE" })
        : await client.request("/v1/cli/sessions"),
    );
    return;
  }
  if (command === "project" && action === "create") {
    if (!v.org || !v.site || !v.name || !v.environment)
      throw new CloudError("PROJECT_FIELDS_REQUIRED");
    scopePath({ org: v.org, site: v.site, environment: v.environment });
    print(
      await client.request(`/v1/orgs/${v.org}/projects`, {
        method: "POST",
        headers: { "idempotency-key": v["request-id"] ?? randomUUID() },
        body: {
          name: v.name,
          site: v.site,
          environment: v.environment,
          ...(v["website-url"] ? { websiteUrl: v["website-url"] } : {}),
          ...(v["notification-url"]
            ? { notificationUrl: v["notification-url"] }
            : {}),
        },
      }),
    );
    return;
  }
  if (command === "environment" && action === "create") {
    if (!client.scope || !v.environment)
      throw new CloudError("ENVIRONMENT_FIELDS_REQUIRED");
    print(
      await client.request(
        `/v1/orgs/${client.scope.org}/projects/${client.scope.site}/environments`,
        {
          method: "POST",
          headers: { "idempotency-key": v["request-id"] ?? randomUUID() },
          body: {
            sourceEnvironment: client.scope.environment,
            environment: v.environment,
            ...(v["website-url"] ? { websiteUrl: v["website-url"] } : {}),
            ...(v["notification-url"]
              ? { notificationUrl: v["notification-url"] }
              : {}),
          },
        },
      ),
    );
    return;
  }
  if (command === "connect") {
    const folder = v.directory
      ? directory
      : path.resolve(await ask("Project folder", process.cwd()));
    if (!(await stat(folder)).isDirectory())
      throw new CloudError("PROJECT_FOLDER_REQUIRED");
    const workspace = v.scope ? undefined : await client.request("/v1/me");
    const scope = v.scope
      ? parseScope(v.scope)
      : await choose(
          workspace.environments.map((s) => ({
            label: `${s.projectName ?? s.site} · ${s.org}/${s.site}/${s.environment}`,
            value: { org: s.org, site: s.site, environment: s.environment },
          })),
          "Project and environment number",
        );
    const previous = await loadBinding(folder);
    const next = {
      version: 1,
      apiUrl,
      ...(dashboardUrl ? { dashboardUrl: serviceUrl(dashboardUrl) } : {}),
      scope,
    };
    if (
      previous &&
      (serviceUrl(previous.apiUrl) !== apiUrl ||
        scopePath(previous.scope) !== scopePath(scope) ||
        (previous.dashboardUrl ?? "") !== (next.dashboardUrl ?? "")) &&
      !v.replace
    )
      throw new CloudError(
        "FOLDER_ALREADY_CONNECTED: use --replace to change its binding",
      );
    client.scope = scope;
    await client.scoped();
    await client.scoped("/connections", { method: "POST", body: {} });
    if (!previous || v.replace)
      await writeFile(
        path.join(folder, "crosswind.cloud.json"),
        JSON.stringify(next, null, 2) + "\n",
        { flag: previous ? "w" : "wx" },
      );
    print({
      connected: true,
      directory: folder,
      scope,
      next: "Run crosswind status to see the next setup step for this environment.",
    });
    return;
  }
  throw new CloudError("UNKNOWN_COMMAND");
}
