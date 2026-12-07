---
name: chp-go-live
description: Get a Citizen Hosting Pipeline app ready to merge and deploy - final checks, runbook, dependencies, approvals and the pull request. Use when someone says the app is ready, wants to ship, deploy, go live or open a pull request, or when the pipeline, dependencies or operability checks fail (controls C09, C10, C16).
---

# Ready to go live

## 1. Run the gate locally

Call `check_repo` with `stage: deploy`. This is the strictest stage: approvals still in progress count as failures. Fix everything you can; for approvals the person is waiting on, tell them who they're waiting for.

Run `npm test` and make sure every route has at least one test.

## 2. Runbook (C16)

Update `RUNBOOK.md` from the code: what the app does, who owns it, what it depends on (connectors, AI endpoints), what "broken" looks like, and what to do first. Leave the platform sections (health, logs, rollback) as they are. From T2 it needs the restore section.

## 3. Dependencies (C10)

Every dependency pinned to an exact version, lockfile committed, `.github/dependabot.yml` kept. Remove anything unused.

## 4. Pull request

1. Commit on a branch, not `main`.
2. Push and open a pull request. The pipeline runs the same `chp check` plus CodeQL, secret scanning, dependency review and the tests. Branch rules block merging until they pass.
3. Write the PR description for a reviewer: what changed, what data it touches, anything that changed in the manifest.

## 5. Approvals by tier

- **T1:** none. Merging deploys.
- **T2:** the business owner approves the first deploy in the `chp-t2` environment; the privacy office approves the PTA if personal information is involved.
- **T3:** architecture, cyber security and a privacy impact assessment. Talk to the platform team early.

## After go-live

The platform watches `/health`, sends logs to the central workspace and raises Dependabot updates. Merge patches promptly: past the Essential Eight window the app is flagged, then stopped. The owner recertifies the app every year.
