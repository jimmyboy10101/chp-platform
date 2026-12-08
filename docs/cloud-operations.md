# What the cloud team can ask of CHP

The cloud team runs the subscription that citizen apps land in. Their questions are about placement, access, capacity and what happens when something goes wrong. `chp portfolio --audience cloud` answers four of them from the app repos, each in a sentence. The rest are answered by how the platform is built: the OpenTofu code in [`infra/`](../infra/README.md).

```sh
node examples/sample-portfolio.js ../demo-portfolio
chp portfolio ../demo-portfolio --audience cloud                      # the cloud team's four questions
chp portfolio ../demo-portfolio --question capacity --format json     # one answer, for a dashboard
```

## Answered from the app repos

| Question | How CHP answers it |
|---|---|
| Where will these apps run, and do they meet our placement and tagging rules? | Each app's landing zone (one resource group per tier), the shared environment and region, any app missing a required tag, and any app whose code refers to a region outside the allowed ones. |
| If every app got busy at once, how much would they use and cost? | Peak vCPU and memory with every app at its replica limit, the most hosting could cost in a month at that limit, the expected cost, and log volume. |
| If we changed cloud provider, what would we have to change? | Which apps read sign-in outside `src/auth.js`, which call an AI endpoint tied to one provider, and which reach data through the connector gateway. See [portability.md](portability.md). |
| What does the cloud team need to do this month? | Expired sandboxes to delete or promote, apps estimated over budget, apps to hand to a supported team, overdue recertifications to chase, and apps that read sign-in in more than one file. |

From the sample portfolio:

> At their limits (2 replicas of 0.25 vCPU and 0.5 GiB each) the 12 apps would use 6 vCPU and 12 GiB if every one got busy at once; compare that with the environment's core quota, which depends on the subscription. No app keeps a replica running when idle, so a quiet day costs next to nothing. Flat out all month, hosting would cost at most A$984.36 a month, against about A$77.72 expected. Logs come to about 1.7 GB a month.

> 4 things this month: delete or promote meeting-notes (an expired sandbox in rg-chp-t0); check why assignment-feedback is estimated at A$127.68 against A$50.00, before the budget alerts fire; plan a handover to a supported team for wellbeing-referrals, assignment-feedback and course-planner; and chase the owner of timetable-bot, overdue for recertification.

## Answered by how the platform is built

These describe the platform as `infra/azure/platform` and `infra/modules/azure-container-app` build it. The pipeline still deploys with the Azure CLI today; switching it to the OpenTofu root is the next step (see [infra/README.md](../infra/README.md)).

| Question | Answer |
|---|---|
| Who can deploy, and to what? | One managed identity per tier. An app's pipeline signs in with GitHub OIDC, so no credential is stored anywhere, and only from its tier's GitHub environment, which carries that tier's approvals. The identity can manage resources in its own landing zone, place apps in the shared environment, and read and write its own tier's state. It can't touch another tier or anything else in the subscription. |
| How does an app get onboarded, and offboarded? | Onboarding is one line in the platform's `apps` variable: the repo and tier. That creates the federated credential and registers the sign-in callback. Removing the line stops the app deploying; `tofu destroy` on the app's state removes what it deployed. Sandboxes (T0) expire after 30 days. |
| How do we switch an app off quickly? | `az containerapp ingress disable -n <app> -g <landing zone>` stops all traffic at once and keeps the app for investigation. Removing it from `apps` stops new deploys. |
| Can an app reach the rest of our estate? | Not through the platform. Apps hold no keys (the `secrets` check blocks them), reach organisational data only through the connector gateway, which grants access to each app's own managed identity, and call only allowed hosts (the `data-access` check). In this demo apps use external ingress behind sign-in; in production the environment would sit on a private network. |
| What stops runaway cost? | Apps scale to zero and to at most two replicas. Each app gets a monthly budget filtered on its `app` tag, which emails the owner and backup at 80% of actual spend and when the forecast passes 100%. Budgets alert; they don't stop spending. See [finops.md](finops.md). |
| What stops resources landing in the wrong place, or untagged? | The pipeline checks regions and tags before deploy. Azure Policy on every landing zone then refuses resources outside the allowed regions or missing a required tag, including ones made by hand. Both read the same lists in `standards/platform.yaml`, through `chp infra platform`. |
| Where are the logs, and for how long? | One Log Analytics workspace for the shared environment, kept 31 days (the retention included in the price). Apps write structured JSON lines to standard output (the `logging` check), so they need no logging SDK. |
| Where is the infrastructure state, and who can read it? | A storage account in the platform resource group: Entra sign-in only (no shared keys), TLS 1.2, versions kept, deleted blobs recoverable for 30 days, geo-redundant within Australia. Each tier has its own container; the platform's own state is in a container no deploy identity can read. |
| What happens if the region goes down? | Not built yet. Apps are stateless and redeploy from their image, so recovery is a deploy into a second environment in Australia Southeast. Data lives behind the connectors, whose owners carry its recovery. T2 and T3 runbooks need a restore section (the `operability` check). |
| Who do we call about an app? | The owner and backup in its manifest, also on every resource as tags. `chp portfolio --question ownership` lists them, with review dates. |

## Not measured yet

| Question | Where the answer will come from |
|---|---|
| Has anything been changed by hand? | A scheduled `tofu plan` against each app's state shows drift; the Azure activity log shows who made it. |
| How close is the shared environment to its quotas? | The environment's core usage against its quota (`az containerapp env list-usages`). Quotas depend on the subscription, so CHP reads them rather than assuming a number. |
| Are the running images patched? | Registry or Defender for Containers image scans, and the age of each image's base layer. |
| Which hosts do apps actually call? | Outbound traffic logs from the environment. Today the code is checked, not the traffic. |

The portfolio lists these at the end of the cloud team's report, so an estimate is never mistaken for a measurement.
