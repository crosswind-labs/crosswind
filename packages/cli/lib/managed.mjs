import { parseArgs } from "node:util";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { CloudClient, CloudError, serviceUrl, validateCandidateUrl } from "@crosswindcss/cloud";
import { authStore, login, saveAuth, tokenFor } from "./session.mjs";
import { loadBinding, parseScope, projectCommand } from "./project.mjs";
import { setupCommand } from "./setup.mjs";
import { verifyCommand } from "./verification.mjs";
import { publicationCommand } from "./publish.mjs";
import { operatorCommand } from "./operator.mjs";

export const managedCommands = [
  "login",
  "logout",
  "whoami",
  "connect",
  "disconnect",
  "status",
  "cms",
  "verify",
  "usage",
  "doctor",
  "settings",
  "publish",
  "snapshot",
  "event",
  "activate",
  "retire",
  "rollback",
  "retirement-policy",
  "cutover",
  "manifest",
  "jobs",
  "job",
  "attempts",
  "notify",
  "token",
  "identity",
  "project",
  "sessions",
  "environment",
  "skill",
  "capabilities",
];
export const managedUsage = `Crosswind Cloud

Connect a project
  login --dashboard <url>
  project create --org <org> --site <id> --name <name> --environment staging --request-id <key>
  environment create --environment <name> --request-id <key>
  connect --directory <folder> --scope <org/site/environment>
  settings --website-url <url> --notification-url <url>
  skill [--directory <folder>]

Check setup and publish
  status [--release <id>]         Show the target, saved checks and next action
  cms status                      Compare the CMS probe and accepted snapshot
  doctor [--check <name>] [--release <id>] [--url <candidate>]
  snapshot --file <snapshot.json> --sequence <integer>
  event --sequence <integer>       Ask Cloud to pull the configured content
  publish --file <release.json> [--activate [--wait]]
  activate <release> [--notification-url <url>] [--wait]
  verify --release <id> --url <candidate> [--wait] [--timeout <seconds>]
                                  Check CSS, every receiver and candidate HTML

Recover and operate
  jobs [--before <cursor>] | job <id> [--wait] | attempts <id>
  notify <job-id>                  Retry outstanding receiver deliveries
  manifest <release> | usage
  rollback <release> [--notification-url <url>] | retire <release>
  retirement-policy get | set --keep <1-4|manual> [--primary <release>] [--retain <release,...>] [--preview-receivers-file <json>]
  cutover <begin|complete|cancel> <release> --operation <stable-id>

Administer access
  token create --permission <read|content|release> --label <name> --output <file> [--days <1-365> | --never-expires]
  token list [--before <cursor>] | token check [--days <1-365>] | token monitor | token revoke <token-id>
  identity list | identity vercel --team <slug> --project <name> --team-id <id> --project-id <id> --vercel-environment <preview|production>
  identity revoke <identity-id>
  sessions | sessions revoke <id> | logout | whoami | disconnect | capabilities

Use --directory or --api and --scope to select a target. Use --non-interactive
to disable prompts. Pass --scope for production changes in automation.
Use --json for one machine-readable result. Set CROSSWIND_TOKEN on the server.
Settings accept --notification-secret-env <name> and --content-secret-env <name>.
Checks include content, receiver, publication, frontend, candidate and live.
Publication waits verify CSS. Run verify after deployment. Waits default to 300s.
`;
export async function managedMain(argv) {
  const { values: v, positionals: args } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: Object.fromEntries([
      ...[
        "directory",
        "dashboard",
        "api",
        "scope",
        "check",
        "url",
        "release",
        "file",
        "output",
        "sequence",
        "timeout",
        "website-url",
        "notification-url",
        "content-url",
        "content-auth",
        "notification-secret-env",
        "content-secret-env",
        "permission",
        "label",
        "days",
        "org",
        "site",
        "name",
        "environment",
        "request-id",
        "before",
        "team",
        "project",
        "team-id",
        "project-id",
        "vercel-environment",
        "keep",
        "primary",
        "retain",
        "operation",
        "preview-receivers-file",
      ].map((name) => [name, { type: "string" }]),
      ...[
        "json",
        "non-interactive",
        "no-browser",
        "replace",
        "activate",
        "help",
        "never-expires",
        "wait",
      ].map((name) => [name, { type: "boolean" }]),
    ]),
  });
  const [command, action, id] = args;
  if (v.help) {
    console.log(managedUsage);
    return;
  }
  const unattended = v["non-interactive"] || v.json || !process.stdin.isTTY;
  if (command === "connect" && unattended && (!v.directory || !v.scope))
    throw new CloudError("EXPLICIT_CHOICE_REQUIRED");
  if (
    command === "login" &&
    (v["non-interactive"] || v.json || (!process.stdin.isTTY && !v["no-browser"]))
  )
    throw new CloudError("INTERACTIVE_LOGIN_REQUIRED");
  if (["cms", "status", "verify", "doctor"].includes(command)) {
    if (command === "cms" ? action !== "status" || args.length !== 2 : args.length !== 1)
      throw new CloudError("INVALID_ARGUMENTS");
    const allowed = new Set(["directory", "api", "scope", "json", "non-interactive"]);
    if (command !== "cms") allowed.add("release");
    if (command === "verify") for (const name of ["url", "wait", "timeout"]) allowed.add(name);
    if (command === "doctor") {
      allowed.add("check");
      if (v.check === "candidate") allowed.add("url");
    }
    if (Object.keys(v).some((name) => !allowed.has(name)))
      throw new CloudError("INVALID_ARGUMENTS");
    if (command === "verify" || v.check === "candidate") {
      if (!v.release) throw new CloudError("RELEASE_REQUIRED");
      if (!v.url) throw new CloudError("CANDIDATE_URL_REQUIRED");
      validateCandidateUrl(v.url);
    }
  }
  if (v.timeout !== undefined && !v.wait) throw new CloudError("TIMEOUT_REQUIRES_WAIT");
  if (
    v.wait &&
    !(
      command === "verify" ||
      command === "job" ||
      command === "activate" ||
      (command === "publish" && v.activate)
    )
  )
    throw new CloudError("WAIT_REQUIRES_JOB_OR_ACTIVATION");
  const timeout = Number(v.timeout ?? 300);
  if (v.wait && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout * 1000 > 2_147_483_647))
    throw new CloudError("INVALID_WAIT_TIMEOUT");
  const print = (result) =>
    console.log(
      v.json
        ? JSON.stringify(result)
        : typeof result === "string"
          ? result
          : JSON.stringify(result, null, 2),
    );
  if (command === "capabilities") {
    print({
      version: 1,
      commands: managedCommands,
      localCommands: ["demo", "init", "dev", "check", "explain", "build", "preview"],
      checks: ["content", "receiver", "publication", "frontend", "candidate", "live"],
      nonInteractive: true,
      bindingFile: "crosswind.cloud.json",
      configuresApplication: false,
      interactiveLogin: "browser-pkce-loopback",
      sessionDays: 90,
    });
    return;
  }
  let store = await authStore();
  const directory = path.resolve(v.directory ?? process.cwd());
  const dashboardUrl = v.dashboard ?? process.env.CROSSWIND_DASHBOARD_URL ?? store.lastDashboard;
  if (command === "login") {
    if (!dashboardUrl)
      throw new CloudError("DASHBOARD_URL_REQUIRED: use --dashboard <your-console-url>");
    print(await login({ dashboardUrl, noBrowser: v["no-browser"] }));
    return;
  }
  if (command === "skill") {
    const target = path.join(directory, ".agents/skills/crosswind");
    await mkdir(target, { recursive: true });
    const source = await readFile(new URL("../skills/crosswind/SKILL.md", import.meta.url), "utf8");
    await writeFile(path.join(target, "SKILL.md"), source, {
      flag: v.replace ? "w" : "wx",
    });
    print({ installed: true, file: path.join(target, "SKILL.md") });
    return;
  }
  const binding = await loadBinding(directory);
  if (command === "disconnect") {
    if (!binding) throw new CloudError("PROJECT_NOT_CONNECTED");
    await unlink(path.join(directory, "crosswind.cloud.json"));
    print({ disconnected: true, cloudResourcesPreserved: true });
    return;
  }
  let apiUrl = v.api ?? process.env.CROSSWIND_API_URL ?? binding?.apiUrl ?? store.lastApi;
  if (command === "connect" && !apiUrl) {
    if (unattended) throw new CloudError("API_URL_REQUIRED");
    if (!dashboardUrl)
      throw new CloudError(
        "DASHBOARD_URL_REQUIRED: run crosswind login --dashboard <your-console-url>",
      );
    await login({ dashboardUrl, noBrowser: v["no-browser"] });
    store = await authStore();
    apiUrl = store.lastApi;
  }
  if (!apiUrl) throw new CloudError("API_URL_REQUIRED: sign in first or use --api");
  apiUrl = serviceUrl(apiUrl);
  if (command === "logout") {
    const session = store.sessions?.[apiUrl];
    if (!session) throw new CloudError("NO_SAVED_SESSION");
    const expired = session.expiresAt <= Date.now();
    if (!expired) {
      try {
        await new CloudClient({ apiUrl, token: session.token }).request(
          `/v1/cli/sessions/${session.tokenId}`,
          { method: "DELETE" },
        );
      } catch (error) {
        // A revoked session cannot authenticate its own logout. Clear it locally.
        if (error.status !== 401) throw error;
      }
    }
    delete store.sessions[apiUrl];
    if (store.lastApi === apiUrl) {
      delete store.lastApi;
      delete store.lastDashboard;
    }
    await saveAuth(store);
    print({
      signedOut: true,
      ...(expired ? { expired: true } : { revoked: true }),
    });
    return;
  }
  const client = new CloudClient({
    apiUrl,
    token: await tokenFor(apiUrl),
    scope: v.scope ? parseScope(v.scope) : binding?.scope,
  });
  const context = { client, command, action, id, v, directory, print };
  if (
    unattended &&
    !v.scope &&
    client.scope?.environment === "production" &&
    ([
      "verify",
      "doctor",
      "publish",
      "activate",
      "rollback",
      "retire",
      "cutover",
      "settings",
      "event",
      "snapshot",
      "notify",
    ].includes(command) ||
      (command === "retirement-policy" && action === "set") ||
      (command === "token" && ["create", "revoke", "monitor"].includes(action)) ||
      (command === "identity" && ["vercel", "revoke"].includes(action)))
  )
    throw new CloudError("PRODUCTION_SCOPE_REQUIRED");
  if (["whoami", "sessions", "project", "environment", "connect"].includes(command))
    return projectCommand({ ...context, apiUrl, dashboardUrl });
  if (!client.scope)
    throw new CloudError("PROJECT_NOT_CONNECTED: run crosswind connect or supply --scope");
  if (command === "verify") return verifyCommand({ ...context, timeout });
  if (["status", "usage", "settings", "doctor", "cms"].includes(command))
    return setupCommand(context);
  if (["identity", "token"].includes(command)) return operatorCommand(context);
  return publicationCommand({ ...context, timeout });
}
