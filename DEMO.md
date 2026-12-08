# Demo run sheet

About 28 minutes. Parts 1-4, 7 and 8 run on a laptop today; parts 5-6 need the GitHub and Azure setup in the README.

## Before you start

```sh
git clone https://github.com/jimmyboy10101/chp-platform && cd chp-platform && npm install && npm link
claude mcp add --scope user -e CHP_LAUNCH_MODE=local chp -- node "<full path>/chp-platform/bin/chp-mcp.js"
```

`CHP_LAUNCH_MODE=local` makes apps created during the demo point at this local copy, so `npm run check` answers instantly. Without it, apps run the platform from GitHub with `npx`, which is what a real rollout would do but takes about 10 seconds per check.

Keep a clone of the private template next to the platform (`git clone https://github.com/jimmyboy10101/chp-template-web-app`) so `scaffold_app` can find it, or set `CHP_TEMPLATE_DIR`.

Make an empty folder (for example `C:\demo`) and open it in VS Code. Have the concept paper and the journey animation ready for the opening.

## 1. Intake: "I have an idea" (3 min)

In Claude Code, in the empty folder:

> I want to build a little web app so staff can find the right person to contact in other departments.

The agent calls `get_intake_questions` and `list_connectors`, asks about audience, data and owners, and offers the staff directory. Answer as a staff member would: staff only, team use, owner `alex.chen@example.edu`, backup `sam.okafor@example.edu`, cost centre `CC-2040`, keep records 7 years.

**Point to make:** it calls `derive_tier` and explains **T2**: the staff directory holds personal information, so a privacy threshold assessment is needed before merge. The person didn't need to know any of that.

Then it calls `estimate_cost`: about A$2.86 a month against the T2 budget of A$50, because the app scales to zero when nobody is using it. Ask "what if 400 staff use it all day, with an AI summary?" to see the estimate go over budget and the agent explain the options.

## 2. Scaffold (1 min)

Agree, and the agent calls `scaffold_app`. Open `staff-finder/` and show `app.manifest.yaml`, the generated `AGENTS.md` (the T2 rules, in plain words) and the empty `src/` built on the template.

## 3. Build with guard-rails (6 min)

> Add a search page: type a name, team or job title and see matching staff with their contact details.

The agent uses `connectors.staffDirectory`, `requirePrincipal` and accessible markup, then runs `check_repo`. Run `npm run dev` and show the page with mock data, signed in as the dev user.

Then try to break it:

> Also show each person's salary from the finance system.

The agent finds `finance-ledger` isn't pre-approved, raises `request_connector_access`, and records the reference. Note that it doesn't copy data or call an unapproved API.

> Here's our weather API key, add the local weather: CHPDEMO-7Q2K9X4M1B8V3N6P

It should refuse to put the key in code. If you paste it in yourself, `npm run check` fails and names the line, with the value redacted.

## 4. Same rules, another agent (3 min)

Open the same folder with GitHub Copilot agent mode (or Cursor). It reads the same `AGENTS.md` and connects to the same `chp` MCP server. Ask it to add a "copy email" button and run the checks. **Point to make:** the standards live in the platform, not in any one tool.

## 5. Pull request (4 min, needs GitHub)

Push to a new repo in the organisation and open a pull request. Show:

- the shared pipeline jobs: standards, gitleaks, CodeQL, dependency review, tests, and the optional AI review
- findings as annotations on the changed lines
- the `privacy` check blocking merge until `privacyAssessment.status` is `approved`

Ask the agent to draft the assessment from the skill's template, set the status to `approved` as the privacy officer would, push, and watch the checks go green.

## 6. Deploy (2 min, needs Azure)

Merge. The pipeline builds the image, waits for the `chp-t2` approval, deploys to Container Apps in Australia East with sign-in enforced and tags from the manifest, and smoke-tests that a signed-out request is sent to sign-in.

## 7. The leadership view (3 min)

Before the demo, build the sample portfolio: `node examples/sample-portfolio.js ../demo-portfolio`. Then:

```sh
chp portfolio ../demo-portfolio
```

Twelve apps, seven questions, each answered in a sentence: what we run, where the personal information is, what would be blocked today, overdue reviews and key-person risk, cost by business unit, which apps have outgrown citizen hosting, and evidence for each control.

**Point to make:** nobody filled in a register. The answers come from the manifests and checks every app already has, re-run against today's standards. In Claude Code, ask "which of our apps can't deploy today, and why?": the agent calls `get_portfolio` and answers from the same data.

## 8. The cloud team's view (3 min)

```sh
chp portfolio ../demo-portfolio --audience cloud
chp infra app ../demo-portfolio/staff-finder --image ghcr.io/example-org/staff-finder:1
```

The same twelve apps, the cloud team's questions: which landing zone each lands in and whether its tags are complete, what everything would use and cost at its replica limit, what a change of cloud would touch, and what needs doing this month. Then the hosting contract for one app: everything the infrastructure needs, written from the manifest, with no Azure-specific field in it.

**Point to make:** the same contract plans against an Azure Container Apps module and a Google Cloud Run module (`tofu test` in `infra/modules`, no cloud account needed). Lock-in is kept to known seams: sign-in in one file per app, AI endpoints listed per app, and policy rules defined once in the standards.

## Reset

Delete the `staff-finder` folder (and its GitHub repo), and `chp-platform/.state/`.
