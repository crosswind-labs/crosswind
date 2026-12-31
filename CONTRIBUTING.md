# Contributing to Crosswind

Crosswind is stewarded by Crosswind Labs and combines Apache-2.0 tooling with two-year Fair Source service packages. Read the root [LICENSE](LICENSE), the affected package's own `LICENSE`, and the [licensing FAQ](docs/LICENSING.md). The exact package map is in [`licenses/policy.json`](licenses/policy.json).

## Contribution terms

For a submission solely to Apache-2.0 areas, contribute under Apache License 2.0's normal contribution terms. You do not need to accept a separate Crosswind contributor agreement for an Apache-only submission. Preserve existing notices and identify third-party material and its license.

For a submission affecting BUSL-licensed service code, or a mixed submission including it, read and expressly accept the [Crosswind Contributor Agreement 1.2](CONTRIBUTOR_AGREEMENT.md) using the pull-request checkbox or the statement in the agreement. Identify any employer or other copyright-owning entity on whose behalf you accept, and confirm your authority to grant those rights.

You keep ownership of your contributions. For restricted service-code contributions, the agreement gives Crosswind Labs rights broader than the pre-conversion public grant: operating its managed service, maintaining private modifications, offering separate commercial licenses, and making the promised Apache-2.0 grants for contributed material. It does not cancel users' existing Apache rights, postpone a public version's Change Date, or require unrelated or future contributions.

If more than one author contributes copyrightable material to the restricted portion, each author or authorized rights holder must accept for its own material. A submitter can accept for others only with actual authority. Identify third-party material separately; copying upstream code does not make you its rights holder.

Discussion and routine bug reports do not require agreement acceptance merely to participate. Mark material "Not a Contribution" if you are sharing it only for discussion and not offering it for inclusion. Maintainers must obtain the appropriate rights before incorporating that material.

## Development

Use Node.js 24.15.0 or later in the 24.x line and the pnpm version declared in `package.json`.
Install [Tailpack](https://github.com/crosswind-labs/tailpack) 0.1.0 on your PATH
or set `TAILPACK_BIN` to its absolute path for the local CLI consumer test.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm test:release
pnpm license:check
```

For licensing changes, edit the canonical policy/texts under `licenses/`, then run `pnpm license:sync` to regenerate the root and package licenses. Do not edit generated copies individually. The [maintenance notes](docs/LICENSING-MAINTENANCE.md) cover metadata, dependencies, packaging, and publication dates.

## Pull requests and acceptance records

Explain the problem, resulting behavior, and checks you ran. Select the appropriate contribution path in the pull-request template and identify third-party material. Do not post secrets or private customer information.

Before merging restricted contributions, maintainers must verify actual acceptance by the submitter and other necessary rights holders. A maintainer checking someone else's box is not their acceptance. A checkbox does not prove employer authority. Preserve the version accepted, the submitter's acceptance, and any separate authorization with the submission. Do not assume an automated bot's pull request or a DCO sign-off supplies the additional rights; obtain them from the rights holder or the applicable upstream license. Apache-only submissions need only their applicable Apache contribution rights.
