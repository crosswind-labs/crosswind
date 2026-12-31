import {
  compileCandidates,
  compileRuntime,
  unionCandidates,
  type CompilerInput,
} from "@crosswindcss/compiler";
import { prepare, readAssets } from "@crosswindcss/compiler/managed";
import {
  CssHost,
  CatalogPublication,
  HostError,
  ThreadCompiler,
  TrustedNodeCompiler,
  hostProtocol,
  type Compiler,
  type Snapshot,
} from "@crosswindcss/host";
import { CssHost as SubpathHost } from "@crosswindcss/host/host";
import { LocalArtifactStore, validatePackage } from "@crosswindcss/host/package";
import { CloakCompiler, CloakThreadCompiler } from "@crosswindcss/cloak";
import { selectCloakRelease } from "@crosswindcss/cloak/select";
import { contentCandidates } from "@crosswindcss/cloak/candidates";
import { variantEntries } from "@crosswindcss/cloak/variants";
// @ts-expect-error The preparer is a separate entry point.
import { prepare as rootPrepare } from "@crosswindcss/compiler";
// @ts-expect-error Host classes do not belong to the artifact module.
import { CssHost as PackageHost } from "@crosswindcss/host/package";
// @ts-expect-error Cloak's selector has no compiler exports.
import { CloakCompiler as SelectorCompiler } from "@crosswindcss/cloak/select";

declare const snapshot: Snapshot;
declare const input: CompilerInput;
const selection = selectCloakRelease({ baseEntries: ["shell"] }, {}, snapshot);
const { candidates } = unionCandidates(input, selection);
await compileCandidates({ css: input.css, candidates });
await compileCandidates({ css: input.css, candidates, tailwindVersion: "4.3.5" });
// @ts-expect-error Tailwind 4 uses CSS configuration.
await compileCandidates({ css: input.css, candidates, tailwindVersion: "4.3.5", config: {} });
// @ts-expect-error Only explicitly supported compiler versions are portable.
await compileCandidates({ css: input.css, candidates, tailwindVersion: "4.3.6" });
const custom: Compiler = {
  async compile(artifact, source) {
    if (artifact.format === "crosswind-managed-release")
      return new ThreadCompiler().compile(artifact, source);
    return compileRuntime(artifact, { select: async () => selection }, source);
  },
};
await custom.compile(input, snapshot);
const release = await prepare(input, new Uint8Array(), "ci", await readAssets("assets"));
// @ts-expect-error Preparation requires authoring input.
await prepare(release, new Uint8Array());
const parsed = validatePackage(input);
if (parsed.format === "crosswind-compiler") {
  parsed.baselineBytes?.toFixed();
  // @ts-expect-error Only a prepared release has an executable.
  parsed.executable;
}
await new LocalArtifactStore("data").put(release);
for (const compiler of [
  new ThreadCompiler(),
  new TrustedNodeCompiler({ trusted: true }),
  new CloakThreadCompiler(),
  new CloakCompiler({ trusted: true }),
]) {
  (await compiler.compile(parsed, snapshot)).metadata.selectedEntries?.join(",");
  (await compiler.compile(release, snapshot)).css.toUpperCase();
}

const host: SubpathHost = await CssHost.open({ data: "data" });
(await CssHost.settings(host.data)).port?.toFixed();
const publication = CatalogPublication.make({ runtime: async () => host });
const scope = await publication.scope({
  run: { agency_id: "test" },
  config: { environmentId: "staging" },
  project: { id: "demo" },
  signal: new AbortController().signal,
});
scope.releases[0].frontend_urls.join(",");
const applied = await host.apply({ agency: "test" });
const agency = applied.agency;
const environment = await host.repository.environment(agency, "demo");
environment.project.toUpperCase();
// @ts-expect-error Secrets require explicit access.
environment.credentials.token;
const scoped = await host.repository.environment(agency, "demo", { secrets: true });
scoped.credentials.token.toUpperCase();
const registered = await host.connector(
  "releases",
  { environment: environment.id, artifact: release },
  { trusted: true },
);
registered.release.artifactHash.toUpperCase();
const job = await host.repository.job(agency, registered.jobs[0]);
job.manifest?.cssUrl.toUpperCase();
// @ts-expect-error The job has a finite state machine.
job.status = "finished-ish";
const readiness = await host.platform.readiness(agency, environment.id, release.release);
if (readiness?.ready) readiness.manifest.hash.toUpperCase();
const status = await host.status();
status.jobs[0].updatedAt.toFixed();
// @ts-expect-error No untyped fields on status responses.
status.jobs[0].missing;
new HostError("Invalid site", 400);
const protocol: 1 = hostProtocol;
contentCandidates(snapshot.documents);
variantEntries({ variants: { primary: "button" } }, "primary");
