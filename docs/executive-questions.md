# What leaders can ask of CHP

A pipeline log answers a builder's question: can this change merge? Leaders ask different questions, about every app at once. `chp portfolio` answers seven of them, each in a sentence, with the detail behind it.

```sh
node examples/sample-portfolio.js ../demo-portfolio    # twelve sample apps built from the template
chp portfolio ../demo-portfolio                        # every question
chp portfolio ../demo-portfolio --question cost        # one question
chp portfolio ../demo-portfolio --format markdown      # for a job summary, wiki page or email
chp portfolio ../demo-portfolio --format json          # for Power BI or another dashboard
```

`chp portfolio --audience leaders` shows only these seven; the cloud team's four questions are in [cloud-operations.md](cloud-operations.md).

A leader with an agent can also ask in plain words. The `get_portfolio` MCP tool gives the agent the same answers: "Which apps with personal information can't deploy today?" or "Who owns too many apps?"

## The questions

| # | Question | Usually asked by | How CHP answers it |
|---|---|---|---|
| 1 | What staff-built apps do we run, and how risky are they? | Chief information officer | Counts apps by tier and business unit, from each manifest. |
| 2 | Where is personal and sensitive information, and is it protected? | Privacy officer, data stewards | Lists apps that handle personal or sensitive data, their privacy assessment status, and which apps use each approved connection, with its steward. |
| 3 | Would every app pass our rules today, and where do builders get stuck? | Chief information security officer | Re-runs every check at the pull request bar with today's standards. Names the apps that would be blocked, and the most common problems. |
| 4 | Does every app have an owner, and has it been reviewed on time? | Chief operating officer, internal audit | Checks owners and backups. Flags overdue and upcoming recertifications, expired sandboxes, and people named on too many apps. |
| 5 | What do the apps cost, who pays, and is any over budget? | Chief financial officer | Adds up each app's cost estimate by business unit and cost centre, against its budget. Shows the AI share. |
| 6 | Which apps have outgrown citizen hosting? | Enterprise architecture | Names apps that are T3, over budget, or used by 1,000 people or more, as candidates for a supported team. |
| 7 | Can we show evidence for every control on every app? | Audit and risk committee | For each control: how many apps it applies to, how many pass, and which don't. |

Answers from the sample portfolio read like this:

> 9 of 12 apps pass every check under today's standards (version 0.1.0). 3 can't merge or deploy: wellbeing-referrals (privacy assessment), open-day-volunteers (accessibility) and lab-inventory (secrets).

> About A$222.60 a month (A$2,671.20 a year) at list prices, against budgets of A$510.00. assignment-feedback is A$77.68 over its budget. Faculty of Arts spends the most (A$127.68 a month). AI is A$135.93 of the total, at a planning rate until the AI price is agreed.

## How it works

- **One folder of app repos.** `chp portfolio <dir>` looks for `app.manifest.yaml` in each folder directly inside `<dir>`. A folder whose manifest can't be read is counted as not passing.
- **Today's standards, every time.** It re-runs the checks rather than reading old results. When a standard changes, its effect on every app shows on the next run. To see a proposed change's effect before merging it, run `chp portfolio` from a branch of this repo.
- **The pull request bar.** Checks run at stage `pr`, so "passes" means the app could merge and deploy today. Warnings (an overdue review, a cost over budget) don't block, so security fixes can still ship.
- **Dates in the manifest.** `chp new` records `lifecycle.createdOn`. When the owner recertifies, they set `lifecycle.recertifiedOn` in a pull request, which becomes the evidence. `standards/tiers.yaml` sets the intervals: every 365 days for T1 and T2, 180 days for T3, and sandboxes expire 30 days after creation.

The rules behind the answers live in `src/portfolio.js`:

| Rule | Value |
|---|---|
| A review is "due soon" | within 30 days |
| A key-person risk | one person is owner or backup on 4 or more apps |
| A candidate for a supported team | T3, over budget, or 1,000 or more expected users |
| Cost | estimates from expected use and dated list prices, before the free monthly grant that all apps share ([finops.md](finops.md)) |

## Running it for real

In production, a scheduled workflow would clone every repo with the `chp-app` topic each night, run `chp portfolio --format markdown` into the job summary, and keep the JSON for dashboards. It needs a read-only token for the app repos. That workflow isn't built yet.

## Not measured yet

Some questions need data from the running platform, not the repos:

| Question | Where the answer will come from |
|---|---|
| Are people using the apps? | Entra ID sign-in logs for each app, once apps run on Azure |
| Are known vulnerabilities fixed in time? | Dependabot alerts across the app repos, from the GitHub API |
| What did each app actually cost last month? | Azure Cost Management exports (FOCUS), grouped by the `app` and `costCentre` tags |
| How long does an idea take to reach production? | GitHub: from the first commit to the first deploy to a tier environment |

The portfolio lists these at the end of every report, so nobody mistakes an estimate for a measurement.
