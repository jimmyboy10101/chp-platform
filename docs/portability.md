# Keeping CHP portable

CHP runs on Azure today. Some ties to Azure are worth having: built-in sign-in, scale to zero, policy that refuses bad resources. The rule is that each tie sits behind one seam, so leaving would be a known list of changes, not a rewrite of every app.

## Layer by layer

| Layer | Today | Tie to the provider | How CHP contains it | What a move would change |
|---|---|---|---|---|
| App code | A container image that listens on port 8080 and reads settings from environment variables | None | The template, and the checks every app passes | Nothing |
| Sign-in | Container Apps' built-in sign-in, which passes the user in the `x-ms-client-principal` header | Medium | Only `src/auth.js` reads the header. The `sign-in` check warns when any other file does, and the cloud team's portfolio names those apps | `src/auth.js` in each app, the same change everywhere. Google's Identity-Aware Proxy and AWS load balancers pass the user in their own headers. |
| Organisational data | Connectors, reached at `CHP_CONNECTOR_<ID>_URL` | None for the app | The gateway address is one setting (`hosting.connectorGateway` in `standards/platform.yaml`); each app gets its own identity for the gateway to grant access to | Where the gateway runs |
| AI | Approved endpoints, today Azure OpenAI | High, per app | Endpoints are listed in `standards/platform.yaml`; the portfolio lists the apps that use each one | Point apps at an AI gateway with a provider-neutral API, or change each AI app's calls |
| Hosting | Azure Container Apps | Medium | Every hosting module under `infra/modules` takes the same app contract (`infra/contract/app.schema.json`), written from the manifest by `chp infra app` | A new module for the new host. `google-cloud-run` already exists and passes the same tests. |
| Placement rules | Azure Policy: allowed regions, required tags | Medium | The rules are defined once in `standards/platform.yaml`; `chp infra platform` feeds them to the policy code; each control's `enforce` entry names the equivalents elsewhere | The policy resources: organisation policy constraints on Google Cloud, service control and tag policies on AWS |
| Deploy sign-in | GitHub OIDC, federated to a managed identity per tier | Low | No stored credentials anywhere | The federation target: Workload Identity Federation on Google Cloud, an IAM OIDC provider on AWS |
| Logs | Log Analytics | Medium | Apps write JSON lines to standard output and use no logging SDK | The platform's log destination only |
| Cost | Azure prices in `standards/prices.yaml`; budgets on the `app` tag | Medium | Every resource carries the app's tags; cost exports use FOCUS, which every major cloud supports | A price file for the new host; budgets in the new module |
| Container registry | GitHub Container Registry (`ghcr.io`) | None | Not tied to any cloud | Nothing |
| Infrastructure code | HCL that runs on OpenTofu and Terraform | Low | See below | Nothing, or the choice of tool |
| Pipeline | GitHub Actions | Medium (not a cloud tie) | The logic is in the `chp` CLI, so the workflow only calls it | The workflow file |

`chp portfolio --audience cloud` turns this into an answer for the apps you actually have: which read sign-in in more than one file, which call which AI endpoint, and which use connectors.

## OpenTofu and Terraform

The infrastructure is written in HCL that both tools run, and CI formats, validates and tests every folder with each of them.

- **Why both.** Terraform moved to the Business Source License (BSL 1.1) in August 2023, and IBM completed its purchase of HashiCorp in February 2025. OpenTofu is the open-source fork under the Mozilla Public License 2.0, governed in the open. Both read the same HCL and use the same providers, so writing for both keeps the choice open: an organisation with Terraform skills or a HashiCorp contract can keep it, and one that wants an open licence can use OpenTofu.
- **What that rules out.** No feature only one tool has: no OpenTofu state encryption block or variables in backend settings, no HCP Terraform `cloud` block, no Terraform-only module source features. `required_version = ">= 1.6"` covers both. The tests use `mock_provider`, which needs Terraform 1.7 or OpenTofu 1.8 or later.
- **Provider versions.** Root modules pin exact provider versions (control C10). Lock files aren't committed, because each tool records providers under its own registry address, so one lock file can't serve both. Once an organisation picks a tool, it should commit that tool's lock file.
- **State.** OpenTofu can encrypt state itself; CHP doesn't use that, so the state stays readable by either tool. The storage account protects it instead: Entra sign-in only, no shared keys, one container per tier.

## What has been proven

- The same app contract, written by `chp infra app` from a real manifest, plans cleanly against both the Azure and the Google Cloud module, with mocked providers and no cloud account (`tofu test`).
- A unit test fails if any module's `app` variable drifts from the contract schema, and another if `chp infra platform` writes a variable the platform root doesn't declare.
- The platform root's tests show the landing zones, the per-tier deploy identities, the policy assignments and the sign-in callbacks, and that a region outside the standards or an unknown tier is refused.

Not proven yet: an apply against a real subscription on either cloud, and the Google Cloud platform root (projects, IAP brand, policy constraints), which doesn't exist.
