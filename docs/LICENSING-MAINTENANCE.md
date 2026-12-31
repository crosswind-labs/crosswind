# Maintaining Crosswind's licensing

**Crosswind Labs** stewards Crosswind, licenses the BUSL packages and receives grants under the contributor agreement. These documents do not transfer an individual's existing copyright to a company. Confirm the rights to publish existing work and use the appropriate legal identity consistently before accepting contributions or making separate agreements.

## Canonical sources

- [`licenses/policy.json`](../licenses/policy.json) classifies every package and records Apache-2.0 as the default, BUSL-1.1 as the service license, and Apache-2.0 after two years as the change license.
- [`licenses/BUSL-1.1.txt`](../licenses/BUSL-1.1.txt) is the unmodified standard Business Source License 1.1. Its configurable parameters and additional use grant are supplied separately as that license permits.
- [`licenses/CROSSWIND-ADDITIONAL-USE-GRANT.md`](../licenses/CROSSWIND-ADDITIONAL-USE-GRANT.md) permits production use except the defined standalone managed-service offering, whether paid or free, and explains the two-year Change Date.
- [`licenses/APACHE-2.0.txt`](../licenses/APACHE-2.0.txt) is the unmodified Apache License 2.0, used immediately for open-source packages and as the automatic change license for service versions.
- [`licenses/NOTICE.txt`](../licenses/NOTICE.txt) preserves first-party copyright notices. It is not a copyright assignment or a service restriction.

The root and each package carry generated, self-contained `LICENSE` files. The root default does not offer an Apache alternative for material in a BUSL package before its Change Date. Each restricted package carries all parameters, the complete use grant, the unchanged BUSL terms, and the complete future Apache license. An isolated archive does not need a live website or a file outside that archive to receive its license.

Run `pnpm license:sync` after editing the canonical sources and `pnpm license:check` before release. CI checks the same matrix, metadata, complete license copies, and direct npm dependency boundaries. A new package must be explicitly classified. Keep standard license texts unchanged; edit the supported parameters and Crosswind's use grant instead. Review actual package archives and third-party notices separately.

## Upstream text provenance

Both standard texts were retrieved on 2026-10-22. The generator checks their SHA-256 values to prevent accidental editing:

- BUSL-1.1: https://raw.githubusercontent.com/spdx/license-list-data/main/text/BUSL-1.1.txt — `d90560217049db1d6020ec7cf482da4198bfa372dffd22270ba08fd8088cd93b`.
- Apache-2.0: https://www.apache.org/licenses/LICENSE-2.0.txt — `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`.

[MariaDB's terms](https://mariadb.com/bsl11/) permit use of the BUSL text subject to its covenants, including a specified additional use grant and Change Date and a GPL-compatible change license. Apache-2.0 is compatible with GPLv3. The standard BUSL terms remain unchanged. Crosswind specifies its Change Date by a deterministic second-anniversary rule rather than inserting a guessed date before anything is public.

## Package boundaries and metadata

Apache-2.0 applies immediately to the CLI, protocol, frontend integrations, general CMS adapters and publisher. The compiler, host and `@crosswindcss/cloak` use BUSL-1.1. The optional Cloak adapter provides block selection helpers and exposes two Host compilers under compatibility names. Changing that package boundary requires a licensing review.

npm package manifests use the applicable standard SPDX identifier, `Apache-2.0` or `BUSL-1.1`, and explicitly include `LICENSE` in their `files` list. The private root uses `SEE LICENSE IN LICENSE` to avoid presenting the entire mixed-license repository as Apache-only. The Composer integration declares `Apache-2.0` and carries its own complete license. [Tailpack](https://github.com/crosswind-labs/tailpack) maintains its license separately. There is no `MIT OR ...` alternative for service code and no need for obsolete ELv2-specific metadata.

The checker rejects direct runtime dependencies from Apache npm packages to restricted Crosswind packages. This protects the intended consumer boundary; it is not a full dependency-license audit or a legal opinion on every possible bundle. Build outputs that bundle restricted code retain its terms before conversion even when the bundling tool is Apache-licensed.

## First public availability and release evidence

The two-year clock runs from each specific version's first publicly available distribution by Crosswind Labs under the specified terms. Each source snapshot and release has its own date. An earlier private commit timestamp does not start that clock. A later tag, package publication, repository move, or repackaging does not postpone a date that already started. A source release can precede a package release; use the earlier actual public distribution for that material.

Keep evidence of first public availability: public commit references and their publication events, release/tag identifiers, package publication timestamps, archived complete license files, and the corresponding source revision. Prefer an explicit release note recording `First publicly available: YYYY-MM-DD` and `Apache-2.0 change date: YYYY-MM-DD`, calculated from the actual earliest public availability. These records are evidence, not prerequisites for users' rights; omitting them cannot extend a clock that has already started. Do not fill them with an invented date while the repository is private.

The Change Date is the second anniversary, with February 29 mapping to February 28 in the second subsequent year. Each grant is automatic; no later license-file edit, corporate approval, continued operation, or customer registration is needed. Maintain the public sources and version history so the promised older versions remain accessible. New code may start its own clock but does not re-restrict unchanged older material. Do not backport newer restricted code into an older Apache release while claiming that newer material has already converted.

After a version converts, all production uses including competing free or paid hosting are available under Apache-2.0. Never describe the standalone-service restriction as permanent or as surviving conversion. Those permanent restrictions would contradict the promised open-source conversion.

## Contribution records

Apache-only submissions use Apache-2.0's contribution terms without an additional Crosswind agreement. BUSL-only and mixed submissions require express acceptance of [Contributor Agreement 1.2](../CONTRIBUTOR_AGREEMENT.md), as described in [CONTRIBUTING.md](../CONTRIBUTING.md). It grants Crosswind Labs the rights needed for its own service, separate commercial licensing, and the public Apache conversion of contributed material. The agreement does not cancel licenses already granted to users.

The pull-request template offers these two paths and asks about ownership and third-party material. This remains a manual acceptance process, not an installed external CLA service. Before merging restricted material, verify acceptance by each relevant rights holder or its authorized representative. A maintainer-edited checkbox, bot submission, or DCO sign-off does not itself supply that grant. Preserve the version accepted, the actual acceptance record, and any employer authorization. Agreement revisions do not retrospectively bind earlier submissions.

## Public release and Fair Source descriptions

The [Fair Source Definition](https://fair.io/about/) requires actual public source access, broad permissions with minimal business-model restrictions, and delayed open-source publication. Crosswind's selected BUSL configuration is designed around those criteria. Preparing a private repository is not the same as publishing Fair Source software.

Before making the public claim, publish the complete source of the relevant service versions under these terms. Describe the open-source packages and Fair Source service packages separately. Safe wording is “a Fair Source model similar to Sentry, with two-year Apache-2.0 conversion.” Do not claim the license is Sentry's exact FSL, that Fair.io reviewed this configuration, that Crosswind Labs is listed as an adopter, or that Sentry endorses Crosswind. Fair.io recognizes the [BUSL family](https://fair.io/licenses/), but its [governance notes](https://github.com/fairsource/fair.io#governance-and-process) call for review of individual BUSL configurations when considering company listings. This change does not submit a listing or announce anything publicly.

If the commercial service later includes private billing, account-management, or operations code, these package licenses do not automatically make that code Fair Source or promise to publish it. Scope public descriptions to the code actually available and licensed this way.

## Source history

Keep the original development history and old package archives private. Use the reviewed revision in the independent Crosswind repository for public releases. Check the visible branches, tags, pull requests and build artifacts before changing repository visibility. Preserve third-party notices in the exported files. A change to the current license does not revoke rights in a previously distributed copy.

## Release review

1. Run license synchronization/checks and the normal checks relevant to the change.
2. Follow the [release guide](RELEASING.md) to inspect the 20 npm archives, the WordPress distribution and the source export. Verify the license files and third-party notices in each. [Tailpack ships independently](https://github.com/crosswind-labs/tailpack/blob/main/RELEASING.md) through npm, [crates.io](https://crates.io/crates/tailpack) and Homebrew. Crosswind tests the pinned scanner without republishing it.
3. Verify the earliest actual public dates for new code and record both first-publication and conversion dates in release evidence.
4. Confirm that descriptions distinguish immediate Apache packages from pre-conversion BUSL service code and do not promise permanent restrictions.
5. Verify restricted-code contribution grants and the rights to make both the future Apache grant and any separate current-service authorization.
