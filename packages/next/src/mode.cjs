/** Shared by Next, PostCSS, and the local launcher. */
module.exports = function crosswindMode(environment = process.env, project) {
  const read = (key) =>
    environment[key] ?? (project ? environment[`${project.toUpperCase()}_${key}`] : undefined);
  if (read("CROSSWIND_ENABLED") !== "1") return "off";
  const mode = read("CROSSWIND_MODE");
  if (mode !== undefined && !["source", "catalog"].includes(mode))
    throw new Error("CROSSWIND_MODE must be source or catalog");
  return mode ?? (environment.NODE_ENV === "production" ? "catalog" : "source");
};
