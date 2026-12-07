---
name: chp-new-app
description: Start a new app on the Citizen Hosting Pipeline, or update an app's manifest when its purpose, data, audience or AI use changes. Use when someone says they want to build, make or start an app, tool or site for work, or when a change adds new data, users or AI.
---

# New app intake

The goal: a person describes what they want, you turn it into an `app.manifest.yaml`, the platform works out the risk tier, and you create the app from the organisation's template. Keep it a conversation, not a form.

## Steps

1. **Ask the intake questions.** Call the `get_intake_questions` tool and ask them in plain words, two or three at a time. Offer sensible defaults. Before asking about data, call `list_connectors` and offer the connectors that match what they described.
2. **Work out the tier.** Call `derive_tier` with the answers. Tell the person the tier, the reasons and what it means for them (approvals, how deploys work) in two or three sentences. If the tier surprises them, say which answer drives it. Don't talk them into a lower tier.
3. **Confirm, then create.** Once they agree, call `scaffold_app` with every manifest field. It copies the template, writes the manifest with the derived tier and adds this agent pack. Tell them where the app is and how to run it (`npm run dev`).
4. **Raise access requests now.** If a connector's access isn't pre-approved, call `request_connector_access` straight away and put the reference in `approvalRef`. Approvals take time; start them early.
5. **Run the checks.** Call `check_repo` on the new folder. A fresh app should pass, with warnings only for approvals still in progress.

## When an existing app changes

If a change adds a connector, personal information, a wider audience or AI:

1. Update `app.manifest.yaml` in the same change.
2. Call `derive_tier` with `dir`. If the tier goes up, set the new `tier`, tell the person what it adds, and call `refresh_agent_pack` so the rules in `AGENTS.md` match.
3. Run `check_repo`.

## Good to know

- Owners must be two different staff email addresses at the organisation's domain.
- `personalInfo: true` if the app shows, stores or sends anything about identifiable people, even names and work emails from the staff directory.
- Pick `web-app` as the archetype unless they clearly need something else.
- Names: lowercase letters, numbers and hyphens, 3-32 characters (it becomes the repo and container app name).
