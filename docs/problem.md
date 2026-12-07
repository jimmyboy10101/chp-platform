# The problem CHP solves

Staff who use AI coding tools can build a working app in days. The only governed route to production is the IT delivery process, which is sized for large systems. Faced with that gap, builders publish on personal accounts. The result is apps with no owner on record, no single sign-on, no security or privacy review, and spend that no budget holder can see.

**How might we** give citizen developers a route to production that is faster than the ungoverned one and meets the same security, privacy, accessibility, records and cost obligations as any other system?

Low-code programmes (Power Platform, Workato, n8n) already sit in the governed, fast corner. Pro-code apps reach that speed today only by skipping governance. CHP's job is to move them up without slowing them down.

## Root causes

| Root cause | What it leads to | How CHP responds |
|---|---|---|
| Governance is tied to platforms, not apps. Low-code rules live in the platform; pro-code has none. | No inventory, no connector rules, no owner field | `app.manifest.yaml` and the shared pipeline act as the platform: every app is registered, tiered and owned |
| The only governed route is sized for large systems. | Builders route around IT | Risk tiers: T0 and T1 deploy on passing checks |
| Standards are written for people, and AI tools never read them. | Code breaks standards from the first commit | Skills and the `chp` MCP server put the standards inside the coding tool |
| No one is responsible after launch. | Orphaned apps, unpatched dependencies | Owner and backup owner in the manifest, Dependabot, yearly recertification |
| There is no cheap, approved place to run code. | Personal hosting accounts paid on personal cards | Shared landing zones per tier, with sign-in and logging built in |
| AI made building fast; review stayed manual. | Review queues grow and the shadow route wins | Automated gates; people review only T2 and above |

## Scope

In scope: web apps and APIs built by staff outside IT, with or without AI tools; apps for staff and students up to T2; the whole life of the app from intake to retirement, including its hosting and AI spend.

Out of scope: low-code apps (they stay in the citizen development programme); enterprise systems built or bought by IT (a CHP app that reaches T3 moves to IT); scripts and notebooks that only run on the builder's device; research computing; native mobile and desktop apps.

## How success is measured

Proposed targets for the first 12 months, to be set against baselines from a pilot.

| Measure | Proposed target | Measured from |
|---|---|---|
| New repo to a hosted T1 app | Under 1 day | Pipeline timestamps |
| Request to T2 approval | Under 5 working days | Environment approvals |
| Known shadow apps moved onto CHP or retired | 50% | App amnesty register |
| Apps with a current owner and backup owner | 100% | Manifest against the HR feed |
| Critical dependency fixes merged | Within 7 days | Dependabot pull requests |
| Hosting and AI spend with a cost centre | 100% | Untagged cost in Cost Management |
| Builders who would use CHP again | 80% | Survey after first deploy |

## Assumptions to test in a pilot

| Assumption | Evidence that would test it |
|---|---|
| Many pro-code apps already run outside IT | An app amnesty; cloud app discovery of hosting and AI services; card and expense claims for hosting and AI subscriptions |
| Builders will use a governed route if it is faster | Time to first deploy for 5 to 8 pilot builders, against how they host today |
| The current IT route is too slow for small apps | Lead time of recent small requests through the IT process |
| AI coding tools follow standards when given skills and MCP tools | Share of pilot pull requests that pass `chp check` on the first run |
| Most CHP apps cost little to host | Actual monthly cost of pilot apps against the tier budgets ([finops.md](finops.md)) |
| Security, privacy and records teams accept automated gates as evidence | A walk-through of the gate evidence with each team |
