---
name: chp-personal-information
description: Work with organisational data and personal information in a Citizen Hosting Pipeline app - approved connectors, privacy threshold assessments, data residency and records retention. Use when an app needs staff, student, finance or other organisational data, shows anything about identifiable people, or when the data-access, privacy, residency or records checks fail (controls C04, C06, C07, C17).
---

# Data and personal information

## Getting data (C04)

1. Call `list_connectors`. Use only connectors in the register.
2. Declare each one under `dataSources` in `app.manifest.yaml` with the access you need (`read` unless the app must change data).
3. If the access isn't in the connector's `preApproved` list, call `request_connector_access` and put the returned reference in `approvalRef`.
4. Call data only through `src/connectors.js` (for example `connectors.staffDirectory.read({ q })`). Locally it returns mock data; in production the platform points it at the real service.
5. Never copy exports, CSV files or spreadsheets into the repo, and never call other hosts directly.

Ask only for the fields the app needs, and show only what users need to see.

## Personal information (C07)

If the app shows, stores or sends anything about identifiable people, set `personalInfo: true`. From T2 a privacy threshold assessment (PTA) must be approved before the pull request can merge.

Draft the PTA for the person using [pta-template.md](pta-template.md): fill it from the manifest and the code, mark anything you're unsure of, and ask them to check it before they send it to the privacy office. Then set:

```yaml
privacyAssessment:
  ref: PTA-2026-0042   # the privacy office's reference
  status: submitted    # becomes approved when the privacy office signs off
```

## Residency (C06)

Data stays in Australia East or Australia Southeast. Before suggesting any SaaS, API or SDK, check where it stores and processes data; if it's offshore or unknown, say so and don't use it without an approved exception.

## Retention (C17)

From T2 the manifest needs `retention.class` from the records disposal authority. Ask the person what the app keeps and for how long, suggest they confirm the class with the records team, and if the app stores data, add a scheduled job that deletes records past their retention period.
