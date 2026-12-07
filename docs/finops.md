# Cost and FinOps

Every CHP app should know its cost from day one: the manifest names the cost centre, the pipeline tags every resource, each tier carries a budget, and idle apps are found at recertification. Most apps cost a few dollars a month; the risk is hundreds of small, unowned bills, plus AI tokens.

## What's in the demo today

- `costCentre`, `owner`, `backupOwner` and `businessUnit` are required in `app.manifest.yaml`.
- `chp tags` turns the manifest into resource tags (`app`, `owner`, `backupOwner`, `costCentre`, `businessUnit`, `tier`, `dataClassification`, `managedBy`), and the deploy job applies them to the container app.
- The `cost` check (control C18) reports the cost centre, the tags and the tier's budget.
- `standards/tiers.yaml` sets a monthly budget per tier: A$10 (T0), A$20 (T1), A$50 (T2), A$150 (T3).
- The deploy job creates apps with zero minimum replicas, 0.25 vCPU and 0.5 GiB, so an unused app costs nothing.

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

- [ ] An optional `cost` block in the manifest: expected users, requests a day, AI tokens a request, and a budget override with its approval reference.
- [ ] `chp cost`: estimate the monthly bill from the manifest, the template's sizes and a dated price file in `standards/`; show it in the pull request summary beside the tier budget and warn when it is over.
- [ ] The deploy job creates a monthly Azure budget filtered on the app's tag, alerting the owner and backup owner at 80% of actual and 100% of forecast spend. Azure budgets alert only; they don't stop spending.
- [ ] A `chp-cost-aware` skill so the agent explains likely costs and keeps cheap defaults: scale to zero, small replicas, modest logging, the smallest AI model that does the job.
- [ ] A scheduled workflow that reads a FOCUS cost export and posts last month's cost against budget to each app repo.
- [ ] Requests over the last 60 days shown at recertification, so idle apps are easy to spot.
- [ ] One AI key per app on the approved endpoint (C14), behind a gateway with a monthly token limit per tier.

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
