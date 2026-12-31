# Crosswind licensing

Crosswind combines **Apache-2.0 open-source tooling** with **two-year Fair Source service packages**. Crosswind Labs is the project steward. The compiler, host, and optional Cloak block adapter use Business Source License 1.1 (`BUSL-1.1`) with a broad Crosswind Additional Use Grant. Each version of those packages automatically becomes Apache-2.0 two years after it is first publicly distributed.

The root [LICENSE](../LICENSE) describes the package boundaries. Each package's local `LICENSE` supplies its complete applicable terms. This FAQ explains those terms; it does not add restrictions or replace the licenses.

## Why this model?

Reliable CMS-driven CSS needs ongoing work: compatibility with Tailwind and frameworks, safe compiler execution, dependable publication, security fixes, and improvements to the developer experience. An optional managed service is intended to help fund that maintenance while saving users the work of operating their own compiler infrastructure.

The license keeps self-hosting and building real products available without a subscription. The CLI, frontend integrations and general CMS adapters are open source immediately. The service implementation has a limited protection window, so another provider cannot simply operate our latest service code as a general-purpose compiler product, including a free or subsidized one, during that window.

In return, every published service-code version becomes fully open source after two years. That is an automatic right, not a promise to consider relicensing later. Users can inspect, modify, and self-host current versions, and can maintain or commercially host older converted versions without needing Crosswind Labs to remain in business or approve their plans. The aim is continued investment in software users can keep running and eventually use without a service restriction, not permanent exclusivity.

## How is this similar to Sentry?

Sentry's main product uses the Functional Source License with an Apache-2.0 grant after two years. Crosswind follows the same two-year eventual-open-source model, alongside immediately open-source tooling. See [Sentry's licensing policy](https://open.sentry.io/licensing/) and [current core license](https://github.com/getsentry/sentry/blob/master/LICENSE.md).

The license texts are different. Sentry's FSL defines a competing use in terms of a commercial product or service. Crosswind uses standard BUSL-1.1 with its configurable Additional Use Grant so that the narrow restriction on standalone managed compilation services explicitly covers free and subsidized offerings too. We do not describe Crosswind as using the exact Sentry license or an unchanged FSL.

A concise description is: **“Crosswind uses a Fair Source model similar to Sentry: self-host today, with each service-code version becoming Apache-2.0 after two years. Our CLI, frontend integrations and general CMS adapters use Apache-2.0 from day one.”**

## Which packages are open source immediately?

These packages use Apache License 2.0 now, including commercial-use and hosting rights under that license:

- [Tailpack](https://github.com/crosswind-labs/tailpack/blob/main/LICENSE): the Rust build-time className catalog generator. It runs in users' builds and is not the managed worker.
- [`@crosswindcss/protocol`](../packages/protocol/LICENSE): the shared formats and contracts needed to implement compatible integrations.
- [`@crosswindcss/cli`](../packages/cli/LICENSE): project configuration and launcher tooling. Calling a separately licensed worker does not change that worker's license.
- [`@crosswindcss/next`](../packages/next/LICENSE): frontend stylesheet consumption and development updates.
- [`crosswind/wordpress`](../packages/wordpress/LICENSE): the CMS inventory and manifest integration.
- [`@crosswindcss/publisher`](../packages/publisher/LICENSE): generic storage, manifest, and webhook primitives. The frontend imports its manifest helpers; those helpers should not bring a service restriction into the application.

First-party documentation and tooling outside the package overrides are Apache-2.0 by default. Third-party material keeps its own licenses.

## Which packages use the two-year service license?

- [`@crosswindcss/compiler`](../packages/compiler/LICENSE): candidate selection/union and Tailwind compilation. This is code a managed compiler service would execute.
- [`@crosswindcss/host`](../packages/host/LICENSE): compiler execution, releases, durable jobs, and coordinated publication.
- [`@crosswindcss/cloak`](../packages/cloak/LICENSE) selects entries for projects that use Cloak’s WordPress blocks. Its package root re-exports the Host compilers under their original Cloak names. It uses the same license as Host. Standard WordPress projects can use [`crosswind/wordpress`](../packages/wordpress/README.md) without this adapter.

The package map is recorded in [`licenses/policy.json`](../licenses/policy.json). Packaging and CI checks ensure that each package carries the correct complete license and that immediately open-source npm packages do not acquire direct runtime dependencies on restricted Crosswind packages.

## What can I do before a service version converts?

The Additional Use Grant permits production use for any purpose other than a Competing Managed Compiler Service, as defined in that grant. In particular, you may:

- Run Crosswind for personal, internal, or commercial websites and applications.
- Inspect, modify, and redistribute the source under the applicable license.
- Build and sell websites, applications, implementation work, or qualifying platform subscriptions.
- Use Crosswind in customer-defined CI jobs or on ordinary cloud infrastructure.
- Hire contractors to install and maintain it on your behalf within the service-provider permission.
- Operate Crosswind inside a qualifying larger website/application platform for the projects that platform substantively manages.
- Keep your own application code, customer projects, and modifications private; the public license does not require publishing them.

BUSL-1.1 also independently permits non-production use. The Additional Use Grant does not remove that right. Private evaluation and development are different from operating a public service that processes customers' real projects, regardless of whether that service is labeled a beta or charges money.

## Can a paid website builder use its own Crosswind worker?

Yes. A platform that lets users create and substantively manage websites or applications can run Crosswind internally for those platform-managed projects under the Embedded Platform permission. It can charge for subscriptions, publish the resulting sites, and allow customers to export their sites or CSS to other hosting providers.

The permission does not extend to a general-purpose compilation endpoint for unrelated external projects. Creating a nominal site record solely to unlock an otherwise standalone compiler API does not qualify. An API for building or managing actual platform projects is not automatically prohibited; its purpose and inputs must remain within the embedded conditions.

## What about a free or subsidized worker from a large cloud provider?

During the applicable version's two-year window, a general-purpose managed Crosswind compiler for arbitrary external projects requires separate authorization even when it is free. The same rule applies to paid, invitation-only, white-label, and nominally bundled offerings. Account tenancy does not turn customers into the provider's own internal organization.

That provider can still use Crosswind within a qualifying larger website platform, just as any other provider can. It can also use the Apache-2.0 tools and integrations, write its own independent service implementation, or use a service-code version that has already converted to Apache-2.0.

## Can an agency use Crosswind for client sites?

Yes. An agency can build and manage client websites, maintain a client installation on the client's behalf under the grant, or operate a qualifying embedded website-management platform. It can charge for those activities.

Selling a general-purpose compilation backend to arbitrary external customers is a different offering. Maintaining separate customer tenants or describing that product as consulting does not itself qualify for the exception. The actual functionality and use determine the boundary.

## What happens after two years?

The applicable service-code version becomes available under Apache License 2.0 automatically. Its standalone-service restriction and embedded-platform conditions no longer apply when you use that version under Apache-2.0. You may use it for a competing managed service, free or paid, subject to Apache-2.0's ordinary requirements. No registration, payment, approval, or further relicensing action by Crosswind Labs is required.

The clock runs separately for each publicly distributed source snapshot or release. For example, a version first made public on October 22, 2026 converts on October 22, 2028. A new version first made public on January 15, 2027 converts on January 15, 2029. New code does not postpone the date for older code. Repackaging unchanged code does not restart its clock, and you do not have to upgrade to a newer version.

First public availability is the trigger, not an old private commit date. The license contains a deterministic second-anniversary rule; the February 29 case converts on February 28 of the second subsequent year. Public release records help establish the date, but an omitted record cannot extend an earlier actual public distribution. A third-party redistribution cannot reset the date of Crosswind Labs' material.

## Can the service restriction survive the Apache conversion?

No. A permanently surviving free-service restriction would prevent that version from becoming unrestricted Apache-2.0 software. The protection is a rolling two-year window for new service code. The build-time generator and other Apache packages never have that service restriction in the first place.

Older converted code cannot absorb newer restricted changes merely because it started open source. Check the terms and first-publication dates of any newer material you want to copy or backport. An independently written fix or feature does not become Crosswind code solely because it implements similar functionality.

## Does this license cover my website or generated CSS?

Not merely because Crosswind processed or generated it. You keep your rights in your inputs. Ordinary generated CSS and build-time catalogs can be used, exported, and served without a Crosswind logo or credit. Software, assets, or other protected material actually copied into an output, and third-party material, retain their applicable terms and notices.

Serving CSS to browsers or through a CDN is not, by itself, operating a managed compiler service. Providing an endpoint for external users to obtain compilation and coordinated publication is a different activity.

## Can someone build a competitor using only the Apache packages?

Yes. Open-source rights include commercial competition. A company can use the Rust catalog generator, protocol, publisher, or frontend integrations under Apache-2.0 and implement its own worker without copying restricted material. It can also use upstream Tailwind under Tailwind's own license.

Our service license protects reuse of the current compiler and worker implementation during its two-year window. It does not reserve the concept of CMS-driven CSS, prevent interoperability, or create ownership of independent implementations. Opening the build-time and integration layers deliberately makes those parts easy to adopt and build upon.

## Is Crosswind Fair Source or open source?

The tooling listed above is open source under Apache-2.0 immediately. The service packages use a Fair Source model: readable source, broad use/modification/redistribution rights with a narrow managed-service restriction, and automatic delayed open-source publication. BUSL-1.1 is a [recognized Fair Source license family](https://fair.io/licenses/). The current restricted versions are not OSI-approved open-source software before conversion; they become Apache-2.0 after conversion.

[Fair Source's definition](https://fair.io/about/) also requires actual public access to the source. Preparing license files in a private repository is not enough. Publish the complete source for the versions described as Fair Source before publicly making that claim. These documents do not publish the repository, claim official Fair.io review or listing, or imply Sentry's endorsement.

A future managed cloud product may have private billing, account-management, or operations code outside these packages. The licenses here do not promise to publish that separate code. Describe the published Crosswind packages as Fair Source/open source according to their actual licenses; do not imply that an entire separate private SaaS product is publicly available.

## How are contributions handled?

Contributions solely to Apache-2.0 areas use Apache-2.0's normal contribution terms; no additional Crosswind contributor agreement is required for those contributions. Contributions to BUSL-licensed service code, or mixed submissions including it, require acceptance of the [Crosswind Contributor Agreement 1.2](../CONTRIBUTOR_AGREEMENT.md). Contributors retain ownership. The agreement lets Crosswind Labs operate and separately license the service and make the promised Apache grants for contributed material.

The broader inbound rights do not cancel the Apache rights already granted to users or defer a public service version's Change Date. See [CONTRIBUTING.md](../CONTRIBUTING.md) for the acceptance process.

## Can I get permission to host a current restricted version?

You can ask Crosswind Labs through the [Crosswind repository](https://github.com/crosswind-labs/crosswind). Describe the offering, its inputs, external-project support, and customer access. Do not post secrets or confidential customer details publicly. An actual written authorization from the relevant rights holder is required; a request, silence, or support subscription is not authorization. The repository does not promise that a separate license is available or set its price.

## Where are the binding texts?

The root [LICENSE](../LICENSE) defines the default Apache scope and package overrides. The service-package license files include the parameters, [Crosswind Additional Use Grant 1.0](../licenses/CROSSWIND-ADDITIONAL-USE-GRANT.md), the unchanged standard [BUSL-1.1 text](../licenses/BUSL-1.1.txt), and the full future [Apache-2.0 text](../licenses/APACHE-2.0.txt). Apache packages carry complete local Apache licenses. The [maintenance notes](LICENSING-MAINTENANCE.md) explain synchronization, packaging, first-publication records, and release-history precautions.
