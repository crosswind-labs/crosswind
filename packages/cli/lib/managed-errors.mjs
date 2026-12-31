const next = {
  EXPLICIT_CHOICE_REQUIRED: "Pass --directory and --scope org/site/environment to connect.",
  INTERACTIVE_LOGIN_REQUIRED: "Use CROSSWIND_TOKEN and --api for unattended commands.",
  API_URL_REQUIRED: "Set CROSSWIND_API_URL or pass --api to select a service.",
  PROJECT_NOT_CONNECTED: "Run crosswind connect or supply --scope org/site/environment.",
  PRODUCTION_SCOPE_REQUIRED: "Pass the full production --scope explicitly.",
  LOGIN_REQUIRED: "Run crosswind login or provide CROSSWIND_TOKEN for this service.",
  DASHBOARD_URL_REQUIRED: "Pass --dashboard with your console URL.",
  FOLDER_ALREADY_CONNECTED: "Use --replace to change this folder's binding.",
  RELEASE_REQUIRED: "Pass --release with the exact deployed release ID.",
  PUBLICATION_REQUIRES_SNAPSHOT:
    "The release needs its first complete CMS snapshot. Run crosswind cms status.",
  CANDIDATE_URL_REQUIRED: "Pass --url with the deployed candidate URL.",
  INVALID_CANDIDATE_URL: "Use a public HTTPS URL without a query, fragment or credentials.",
  INVALID_ARGUMENTS: "Run crosswind help cloud to check the available commands and options.",
};

const safeId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);

// Remote messages, raw flag values and credentials never belong in automation logs.
export function managedFailure(error) {
  const key = typeof error?.code === "string" ? error.code.split(":", 1)[0] : "";
  const code = key.startsWith("ERR_PARSE_ARGS_")
    ? "INVALID_ARGUMENTS"
    : /^[A-Z][A-Z0-9_]{0,95}$/.test(key)
      ? key
      : "COMMAND_FAILED";
  const jobId = safeId(error?.jobId) ? error.jobId : undefined;
  return {
    ok: false,
    error: {
      code,
      ...(safeId(error?.requestId) && { requestId: error.requestId }),
      ...(jobId && { jobId }),
    },
    next:
      code === "PUBLICATION_WAIT_TIMED_OUT" && jobId
        ? `Timed out waiting for publication. Resume with crosswind job ${jobId} --wait.`
        : next[code],
  };
}
