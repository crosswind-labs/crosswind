import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
if (args.length !== 1 || !["--check", "--write"].includes(args[0])) {
  throw new Error("Usage: node scripts/sync-license.mjs --check|--write");
}
const write = args[0] === "--write";
const read = (relative) => readFile(path.join(root, relative), "utf8");
const optionalRead = async (relative) => {
  try {
    return await read(relative);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};
const [policyText, notice, apache, busl, grant] = await Promise.all([
  read("licenses/policy.json"),
  read("licenses/NOTICE.txt"),
  read("licenses/APACHE-2.0.txt"),
  read("licenses/BUSL-1.1.txt"),
  read("licenses/CROSSWIND-ADDITIONAL-USE-GRANT.md"),
]);
const policy = JSON.parse(policyText);
if (
  policy.schemaVersion !== 1 ||
  policy.steward !== "Crosswind Labs" ||
  !notice.split("\n").includes(`Project steward: ${policy.steward}`) ||
  !grant.includes(`The Licensor is ${policy.steward}.`) ||
  policy.defaultLicense !== "Apache-2.0" ||
  policy.serviceLicense !== "BUSL-1.1" ||
  policy.changeLicense !== "Apache-2.0" ||
  policy.changeAfterYears !== 2
) {
  throw new Error(
    "Unsupported license policy. Review the generator and documentation before changing the policy.",
  );
}
for (const [name, text, hash] of [
  ["Apache-2.0", apache, "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"],
  ["BUSL-1.1", busl, "d90560217049db1d6020ec7cf482da4198bfa372dffd22270ba08fd8088cd93b"],
]) {
  if (createHash("sha256").update(text).digest("hex") !== hash) {
    throw new Error(`The standard ${name} text has changed. Keep upstream license texts verbatim.`);
  }
}

const discover = async (parent) =>
  (await readdir(path.join(root, parent), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${parent}/${entry.name}`);
const directories = await discover("packages");
const problems = [];
const restricted = Object.entries(policy.packages)
  .filter(([, license]) => license === policy.serviceLicense)
  .map(([directory]) => directory);
const join = (...parts) => parts.map((text) => text.trimEnd()).join("\n\n---\n\n") + "\n";
const rootLicense = join(
  "Crosswind licensing scope\n\nFirst-party files outside the package overrides below are licensed under Apache License 2.0.\nThe following package directories instead use Business Source License 1.1 with the Crosswind\nAdditional Use Grant and a two-year change to Apache License 2.0:\n\n" +
    restricted.map((directory) => `- ${directory}/`).join("\n") +
    "\n\nThose package-level LICENSE files control the applicable packages and include the complete\nparameters, additional use grant, standard BUSL text, and future Apache license. The Apache\nlicense below is not an alternative license for restricted material before its Change Date.\nOther packages have their own complete Apache license copies. Third-party notices still apply.",
  notice,
  apache,
);
const checkOrWrite = async (file, expected) => {
  if (write) await writeFile(path.join(root, file), expected);
  else if ((await optionalRead(file)) !== expected)
    problems.push(`${file}: missing or different from its generated license`);
};
await checkOrWrite("LICENSE", rootLicense);
const rootManifest = JSON.parse(await read("package.json"));
if (rootManifest.license !== "SEE LICENSE IN LICENSE")
  problems.push("package.json: point to the mixed-license root LICENSE");

const manifests = new Map();
for (const directory of directories) {
  const license = policy.packages[directory];
  if (![policy.defaultLicense, policy.serviceLicense].includes(license)) {
    problems.push(`${directory}: explicitly classify this package in licenses/policy.json`);
    continue;
  }
  const npmText = await optionalRead(`${directory}/package.json`);
  const composerText = await optionalRead(`${directory}/composer.json`);
  const npm = npmText ? JSON.parse(npmText) : null;
  const composer = composerText ? JSON.parse(composerText) : null;
  if (npm) manifests.set(npm.name, { directory, license, manifest: npm });
  const name = npm?.name ?? composer?.name ?? directory;
  const parameters = `Business Source License 1.1 — Crosswind parameters\n\nLicensor: ${policy.steward}\nLicensed Work: ${name}, each specific version of the first-party software and\ndocumentation in this package, including its publicly distributed source snapshots.\nAdditional Use Grant: Crosswind Additional Use Grant 1.0, reproduced in full below.\nChange Date: The second anniversary of the first publicly available distribution of\neach specific version of the Licensed Work by Licensor under these terms.\nChange License: Apache License, Version 2.0.\n\nThe Change Date is determined by first public availability, not by the age of a\nprivate commit. Republishing unchanged code does not restart its clock. The grant\nbelow explains the calculation, including the February 29 anniversary rule.`;
  await checkOrWrite(
    `${directory}/LICENSE`,
    license === policy.defaultLicense
      ? join(notice, apache)
      : join(
          notice,
          parameters,
          grant,
          busl,
          "Change License — available for each applicable version on and after its Change Date",
          apache,
        ),
  );

  if (npm && (npm.license !== license || !npm.files?.includes("LICENSE"))) {
    problems.push(`${directory}/package.json: declare ${license} and include LICENSE in files`);
  }
  if (composer && (composer.license !== license || composer.extra?.["crosswind-license"])) {
    problems.push(`${directory}/composer.json: declare ${license} without obsolete ELv2 metadata`);
  }
}
for (const directory of Object.keys(policy.packages)) {
  if (!directories.includes(directory))
    problems.push(`${directory}: policy names a missing package`);
}
for (const { directory, license, manifest } of manifests.values()) {
  if (license !== policy.defaultLicense) continue;
  for (const name of Object.keys({
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  })) {
    if (manifests.get(name)?.license === policy.serviceLicense) {
      problems.push(
        `${directory}: Apache package depends on restricted ${name}; review the boundary before release`,
      );
    }
  }
}
if (problems.length) throw new Error(problems.join("\n"));
console.log(
  `${write ? "Synchronized" : "Verified"} ${directories.length + 1} license files: ${directories.length - restricted.length} Apache packages and ${restricted.length} two-year BUSL service packages.`,
);
