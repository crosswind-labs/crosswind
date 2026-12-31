export function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in the server environment.`);
  return value;
}

export function settings() {
  const transport = required("CROSSWIND_TRANSPORT");
  if (!["host", "source", "cloud"].includes(transport))
    throw Error("Choose host, cloud or source.");
  const cmsUrl = required("CROSSWIND_CMS_URL");
  if (transport === "source") return { transport, cmsUrl };
  const scope = {
    org: required("CROSSWIND_ORG"),
    site: required("CROSSWIND_SITE"),
    environment: required("CROSSWIND_ENVIRONMENT"),
  };
  return {
    transport,
    scope,
    cmsUrl,
    siteId: 1,
    release: required("CROSSWIND_RELEASE"),
    assetOrigin: required("CROSSWIND_ASSET_ORIGIN"),
    notificationSecret: required("CROSSWIND_NOTIFICATION_SECRET"),
    allowLocalHttp: transport === "host" && process.env.FIELD_LOCAL === "1",
    ...(transport === "cloud"
      ? {
          apiUrl: required("CROSSWIND_API_URL"),
          readToken: required("CROSSWIND_READ_TOKEN"),
        }
      : { catalogToken: required("CROSSWIND_CATALOG_TOKEN") }),
  };
}
