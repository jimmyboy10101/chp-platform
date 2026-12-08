# Citizen Hosting Pipeline: platform

Vibe coding lets staff build real web apps. This repo is what lets an organisation host them safely: one set of standards that the coding agent follows, the pipeline enforces and the platform guarantees, whichever agent the person uses.

It works alongside [`chp-template-web-app`](../chp-template-web-app), the starter every app is created from.

Why it exists, and how success is measured: [docs/problem.md](docs/problem.md). How it handles cost: [docs/finops.md](docs/finops.md). What leaders can ask of it: [docs/executive-questions.md](docs/executive-questions.md). What the cloud team can ask of it: [docs/cloud-operations.md](docs/cloud-operations.md). How it avoids lock-in to one cloud: [docs/portability.md](docs/portability.md).

## What's here

| Path | What it is |
|---|---|
| `standards/controls.yaml` | The 18 controls (C01-C18): what each requires, why, who owns it, and how it is advised, gated and enforced. |
| `standards/manifest.schema.json` | Schema for `app.manifest.yaml`, the file every app uses to say what it is and what data it touches. |
| `standards/connectors.yaml` | The approved data connections, with what's pre-approved. |
| `standards/platform.yaml` | The organisation profile: email domain, regions, approved endpoints. Edit this first when adopting. |
| `standards/tiers.yaml` | What T0 Sandbox to T3 Enterprise mean for hosting, budget and approvals. |
| `standards/prices.yaml` | Dated hosting, log and AI prices and the assumptions behind the cost estimate. |
| `bin/chp.js` | The `chp` CLI: `check`, `tier`, `cost`, `portfolio`, `controls`, `explain`, `connectors`, `new`, `agent-pack`, `tags`, `infra`. |
| `bin/chp-mcp.js` | The `chp` MCP server: the same functions as tools for any coding agent. |
| `agent-pack/skills/` | Skills copied into every app for Claude Code (`.claude/skills`) and Copilot (`.github/skills`). |
| `.github/workflows/app-pipeline.yml` | The shared pipeline every app calls: gates on pull requests, build and deploy on merge. |
| `infra/` | OpenTofu (or Terraform) for the platform and each app's hosting, behind one cloud-neutral app contract, with modules for Azure Container Apps and Google Cloud Run. See [infra/README.md](infra/README.md). |
| `docs/` | The problem CHP solves (`problem.md`), how it handles cost (`finops.md`), the questions leaders (`executive-questions.md`) and the cloud team (`cloud-operations.md`) can ask of it, and how it stays portable (`portability.md`). |
| `examples/sample-portfolio.js` | Builds twelve sample apps from the template, to try `chp portfolio`. |

The CLI, the MCP server and the pipeline all run the same code against the same standards, so a pass on a laptop means a pass in CI.

## Quick start

Needs Node.js 24 or later.

```sh
npm install
npm test                              # 88 tests
npm link                              # puts chp and chp-mcp on your PATH
chp check ../chp-template-web-app     # the template passes every check
chp tier ../chp-template-web-app
chp cost ../chp-template-web-app     # monthly estimate against the tier's budget
chp explain C07
```

See every app at once, the way leaders and the cloud team ask about them:

```sh
node examples/sample-portfolio.js ../demo-portfolio
chp portfolio ../demo-portfolio                     # eleven questions, each answered in a sentence
chp portfolio ../demo-portfolio --audience cloud    # only the cloud team's four
```

Write the infrastructure inputs from the standards and a manifest:

```sh
chp infra platform                                  # variables for infra/azure/platform
chp infra app ../chp-template-web-app --image ghcr.io/example-org/starter-web-app:1   # the app contract
```

Create an app without an agent:

```sh
chp new staff-finder --description "Find the right person to contact in other departments." \
  --owner alex.chen@example.edu --backup-owner sam.okafor@example.edu \
  --business-unit "Digital Platforms" --cost-centre CC-2040 \
  --personal-info --connector staff-directory:read --retention "Administrative records - 7 years"
```

## Connect a coding agent

Every app created from the template already has MCP config for Claude Code (`.mcp.json`), VS Code (`.vscode/mcp.json`) and Cursor (`.cursor/mcp.json`). To have the tools available before an app exists, for intake, add the server once at user level:

```sh
# Claude Code
claude mcp add --scope user chp -- node "/path/to/chp-platform/bin/chp-mcp.js"
```

For VS Code, run **MCP: Open User Configuration** and add:

```json
{ "servers": { "chp": { "type": "stdio", "command": "node", "args": ["/path/to/chp-platform/bin/chp-mcp.js"] } } }
```

Tools: `get_intake_questions`, `derive_tier`, `estimate_cost`, `get_applicable_controls`, `explain_control`, `list_connectors`, `request_connector_access`, `scaffold_app`, `check_repo`, `get_portfolio`, `refresh_agent_pack`.

New apps run the server with `npx -p github:<platformRepo> chp-mcp`, using `platformRepo` from `standards/platform.yaml`. To point them at this checkout on disk instead (offline, or while changing the platform), set `CHP_LAUNCH_MODE=local` or pass `--mcp local` to `chp new`.

## The checks

| Check | Controls | Fails when |
|---|---|---|
| `manifest`, `tier` | C05 | the manifest is missing or invalid, or declares a lower tier than the rules give |
| `ownership` | C15 | owner and backup aren't two different staff addresses; (warning) recertification is overdue or a sandbox has expired |
| `sign-in` | C01, C02 | no `requirePrincipal`, a password field, a user store, a hard-coded user list, an admin route without a role check; (warning) code outside `src/auth.js` reads the platform's sign-in header |
| `secrets` | C03 | keys, tokens, private keys, connection strings or `.env` files in the repo |
| `data-access` | C04 | undeclared or unapproved connectors, calls to unapproved hosts, data files full of email addresses |
| `privacy` | C07 | personal information without an approved privacy threshold assessment (warning locally, failure at PR) |
| `residency` | C06 | regions outside Australia East and Southeast |
| `encryption` | C08 | plain http, disabled certificate checks, weak TLS settings |
| `exposure` | C12 | external audience without approval, dev sign-in or anonymous access in deployed config |
| `accessibility` | C13 | missing `lang`, alt text, labels or accessible names |
| `ai-use` | C14 | undeclared AI, public AI APIs, undisclosed AI |
| `logging` | C11 | (warning) no structured logger, `console.log`, logging secrets |
| `operability` | C16 | no `/health`, no runbook, no restore section from T2 |
| `records` | C17 | no retention class from T2 |
| `dependencies` | C10 | no lockfile; warns on unpinned versions or no Dependabot |
| `pipeline` | C09 | the app doesn't call the shared pipeline |
| `cost` | C18 | (warning) the cost estimate is over the tier's budget, or the agreed `cost.budget`; see [docs/finops.md](docs/finops.md) |

Checks only run when their control applies at the app's tier. Stages: `local` is lenient on approvals still in progress; `pr` and `deploy` are strict.

## Adopting it

1. Edit `standards/platform.yaml` (domain, regions, endpoints) and `standards/connectors.yaml` (your data).
2. Review `standards/controls.yaml` with security, privacy and records; owners move each control from `proposed` to `agreed`.
3. Build the platform from `infra/azure/platform` ([infra/README.md](infra/README.md)). To host elsewhere, use or write a module under `infra/modules` for the same app contract; the `enforce` entries name the equivalents on other clouds. Only Azure is wired into the pipeline today.

## Setup still to do

- **GitHub:** the platform repo must be public (or, in an organisation, shared with its repos) so app pipelines can use its workflow. In each app repo, add a ruleset on `main` requiring the `chp` checks, and create `chp-t2` and `chp-t3` environments with required reviewers. CodeQL and dependency review run on public repos; on private repos they need GitHub Code Security and the `CHP_CODE_SECURITY` variable set to `true`, otherwise the pipeline skips them.
- **Azure:** resource groups `rg-chp-t0` to `rg-chp-t3` in Australia East with allowed-locations and required-tags policies, a Container Apps environment and Log Analytics workspace, an Entra app registration for sign-in, and a federated credential so the pipeline signs in with OIDC. `infra/azure/platform` builds all of these with OpenTofu, with one deploy identity per tier. The deploy job reads `CHP_AZURE_CLIENT_ID`, `CHP_AZURE_TENANT_ID`, `CHP_AZURE_SUBSCRIPTION_ID`, `CHP_CONTAINERAPPS_ENVIRONMENT_ID` and `CHP_ENTRA_CLIENT_ID` as variables, `CHP_ENTRA_CLIENT_SECRET` as a secret, and runs only when `CHP_DEPLOY_ENABLED` is `true`.
- **AI review:** set the `ANTHROPIC_API_KEY` secret and `CHP_AI_REVIEW_ENABLED` to `true`.

In an organisation these are organisation-level variables and secrets, set once. On a personal account they are set on each app repo.

## Demo shortcuts

These stand in for real integrations: connectors return mock data, access requests go to `.state/access-requests.jsonl` rather than a service desk, owners aren't checked against HR, and apps use external ingress behind Entra sign-in rather than a private network. The `cost` check estimates each app's monthly cost against its budget. The OpenTofu app module creates each app's budget, but the deploy job still uses the Azure CLI and doesn't create one yet ([docs/finops.md](docs/finops.md) lists the planned cost features). Neither the deploy job nor the OpenTofu code has run against Azure yet.
