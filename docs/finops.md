# Cost and FinOps

Every CHP app should know its cost from day one: the manifest names the cost centre, the pipeline tags every resource, each tier carries a budget, and idle apps are found at recertification. Most apps cost a few dollars a month; the risk is hundreds of small, unowned bills, plus AI tokens.

## What's in the demo today

- `costCentre`, `owner`, `backupOwner` and `businessUnit` are required in `app.manifest.yaml`.
- `chp tags` turns the manifest into resource tags (`app`, `owner`, `backupOwner`, `costCentre`, `businessUnit`, `tier`, `dataClassification`, `managedBy`), and the deploy job applies them to the container app.
- `standards/tiers.yaml` sets a monthly budget per tier: A$10 (T0), A$20 (T1), A$50 (T2), A$150 (T3).
- The deploy job creates apps with zero minimum replicas, 0.25 vCPU and 0.5 GiB (`hosting.replica` in `standards/platform.yaml`, kept in step with the pipeline by a test), so an unused app costs nothing.
- `chp cost` estimates the monthly bill: hosting, requests, logs and AI, priced from the dated rates in `standards/prices.yaml`, against the tier's budget. Agents get the same estimate from the `estimate_cost` MCP tool at intake.
- An optional `cost` block in the manifest sets expected use (users, requests per user a working day, busy hours a working day, AI requests and tokens) and an agreed budget with its approval reference. Without it, the platform defaults apply.
- The `cost` check (control C18) reports the cost centre, the tags and the estimate against the budget, which shows in the pull request summary. It warns, without blocking, when the estimate is over budget.

```text
$ chp cost
✔ starter-web-app: estimated A$2.86 a month, within the T1 Team budget of A$20

  Hosting   A$2.51   0.25 vCPU, 0.5 GiB for 2 busy hours a working day; scales to zero otherwise
  Requests  A$0.01   8,800 requests a month
  Logs      A$0.34   0.07 GB a month into Log Analytics
  AI        A$0.00   No AI declared
  Total     A$2.86
```

The AI rate in `standards/prices.yaml` is a placeholder (US$1 per million tokens) until the approved endpoint's price is set; estimates say so.

## What an app costs

Azure Container Apps consumption plan, australiaeast, retail prices checked 7 December 2026, before the free grant.

| Example app | Setup | A$ per month |
|---|---|---|
| Light staff tool | 0.25 vCPU, 0.5 GiB, scales to zero, about 2 hours of use per working day | 2.54 |
| Team tool kept warm | Same size, one replica always on, busy 8 hours per working day | 19.00 |
| Busy or badly tuned app | 0.5 vCPU, 1 GiB, busy around the clock | 82.62 |
| Logging, any app | 1 GB a month into Log Analytics | 5.03 |

Rates used, converted at the price list's own A$1.507 per US$: A$0.0000512 per vCPU-second active, A$0.0000060 idle, A$0.0000060 per GiB-second, A$0.60 per million requests, A$5.03 per GB of logs (31 days' retention included). The free grant of 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests is per subscription per month, worth about A$12.60. Private endpoints or planned maintenance on the environment add a Dedicated Plan Management charge of about A$110 a month per environment.

AI tokens can dwarf hosting: 200 staff using an assistant 10 times a working day at 3,000 tokens a request is 132 million tokens a month, and every US$1 per million tokens adds about A$199.

## Planned changes

- [x] An optional `cost` block in the manifest: expected users, requests a day, AI tokens a request, and a budget override with its approval reference.
- [x] `chp cost`: estimate the monthly bill from the manifest, the template's sizes and a dated price file in `standards/`; show it in the pull request summary beside the tier budget and warn when it is over.
- [ ] The deploy job creates a monthly Azure budget filtered on the app's tag, alerting the owner and backup owner at 80% of actual and 100% of forecast spend. Azure budgets alert only; they don't stop spending. The OpenTofu module `infra/modules/azure-container-app` creates this budget; it takes effect when the deploy job switches to it.
- [ ] A `chp-cost-aware` skill so the agent explains likely costs and keeps cheap defaults: scale to zero, small replicas, modest logging, the smallest AI model that does the job.
- [ ] A scheduled workflow that reads a FOCUS cost export and posts last month's cost against budget to each app repo.
- [ ] Requests over the last 60 days shown at recertification, so idle apps are easy to spot.
- [ ] One AI key per app on the approved endpoint (C14), behind a gateway with a monthly token limit per tier.

## Metering and showback

Showback works if every cost record carries the app's name. Azure resources already get the `app` tag from the manifest; AI calls need the same name on their key. A registry built nightly from every repo's `app.manifest.yaml` supplies the owner, cost centre, business unit and tier, so reports don't depend on tags staying correct.

```mermaid
flowchart LR
  azure[Azure cost data<br/>hosting, logs, AI resources] --> data
  gateway[AI gateway logs<br/>tokens by app and model] --> data
  provider[AI provider reports<br/>usage by API key] --> data
  tools[Coding tool telemetry<br/>Claude Code, Copilot by user] --> data
  registry[App registry<br/>manifests: owner, cost centre] --> data
  data[(Cost dataset<br/>FOCUS and token rows,<br/>joined on app name)] --> showback[Showback report]
  data --> repo[App repo summary]
  data --> alerts[Alerts: budgets,<br/>anomalies, token quota]
  data --> recert[Recertification]
```

Keep two AI cost streams apart: **run time**, the app's own model calls, charged to the app's cost centre; and **build time**, the coding tools builders use (Claude Code, GitHub Copilot, Cursor), charged to the builder's team.

| Need | Pilot | At scale |
|---|---|---|
| Hosting cost by app | A scheduled GitHub Action calls the Cost Management Query API, grouped by the `app` tag | Daily FOCUS exports to storage, loaded into Microsoft's FinOps hubs |
| Token use by app | An API key (or AI resource) per app, read from the provider's usage reports by key and model | An AI gateway with a key per app that logs tokens by app and model: Azure API Management's `llm-emit-token-metric` policy, or the LiteLLM proxy |
| Token limits | The provider's spend limits per key or workspace | Gateway quotas per app: `llm-token-limit` sets tokens per minute and a monthly quota, answering 429 or 403 when they are used up |
| Coding tool costs | Seat licences paid by the CoE | Claude Code's OpenTelemetry metrics (`claude_code.cost.usage`, `claude_code.token.usage`) and GitHub's Copilot usage metrics, by builder |
| Shared platform costs | Absorbed centrally and shown as one line | Cost allocation rules split shared resource groups by each app's share of cost (needs an EA or MCA) |
| Showback | A monthly summary posted to each app repo; a Cost analysis view emailed to each business unit | A Power BI report by business unit, owner and app, built on the FinOps hub |
| Alerts | Budgets filtered on the `app` tag; cost anomaly alerts | The same, plus a gateway alert when an app nears its token quota |
| Unit economics | Not in the pilot | Cost per request and per active user, from Container Apps request metrics and gateway token metrics |

Three design choices hold it together:

- **The pipeline issues the AI key.** When the manifest declares `aiUse`, deploy creates the app's gateway key, named after the app, and stores it in Key Vault. No two apps share a key.
- **Price daily, reconcile monthly.** Gateway logs price tokens at list price for daily views; the month closes on the invoice (FOCUS export or provider cost report), which reflects discounts and caching.
- **Report against the manifest, not the tag.** When a resource's `costCentre` tag disagrees with the manifest, the report uses the manifest and flags the mismatch to the platform team.

## Allocation and chargeback

Direct costs follow the tags. Shared costs (the Container Apps environment, Log Analytics workspace, container registry and the CoE's time) are absorbed centrally at first, with logs split by each app's volume once there is data. Start with central funding and monthly showback; decide on chargeback after 12 months, with a minimum below which costs aren't charged back.

## Fit with the FinOps Framework

CHP supports these FinOps Framework capabilities for its own apps: Allocation, Data Ingestion (FOCUS exports), Reporting & Analytics, Anomaly Management, Planning & Estimating, Budgeting, Unit Economics, Usage Optimization, Governance, Policy & Risk, Invoicing & Chargeback, and FinOps Education & Enablement. Rate optimisation, licensing and contracts stay with the central cloud or FinOps team.

## Sources

- [Azure Container Apps pricing](https://azure.microsoft.com/en-us/pricing/details/container-apps/) and [billing](https://learn.microsoft.com/azure/container-apps/billing)
- [Azure Retail Prices API](https://prices.azure.com/api/retail/prices)
- [Azure Monitor Logs cost calculations](https://learn.microsoft.com/azure/azure-monitor/logs/cost-logs)
- [Tag inheritance](https://learn.microsoft.com/azure/cost-management-billing/costs/enable-tag-inheritance) and [budgets](https://learn.microsoft.com/azure/cost-management-billing/costs/tutorial-acm-create-budgets) in Cost Management
- [FinOps Framework](https://www.finops.org/framework/), [FinOps for AI](https://www.finops.org/wg/finops-for-ai-overview/) and [FOCUS](https://focus.finops.org/focus-specification/), FinOps Foundation
- [AI gateway capabilities in API Management](https://learn.microsoft.com/azure/api-management/genai-gateway-capabilities), with the [llm-token-limit](https://learn.microsoft.com/azure/api-management/llm-token-limit-policy) and [llm-emit-token-metric](https://learn.microsoft.com/azure/api-management/llm-emit-token-metric-policy) policies
- [LiteLLM spend tracking](https://docs.litellm.ai/docs/proxy/cost_tracking) and [budgets](https://docs.litellm.ai/docs/proxy/users)
- [Cost allocation rules](https://learn.microsoft.com/azure/cost-management-billing/costs/allocate-costs) and [scheduled Cost analysis views](https://learn.microsoft.com/azure/cost-management-billing/costs/save-share-views) in Cost Management
- [Claude Code monitoring](https://code.claude.com/docs/en/monitoring-usage) and the [Usage and Cost API](https://platform.claude.com/docs/en/api/usage-cost-api), Anthropic
