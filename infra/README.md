# CHP infrastructure

OpenTofu code for the platform and for each app's hosting. It also runs on Terraform: see [docs/portability.md](../docs/portability.md) for why, and what that rules out.

```
infra/
  contract/app.schema.json        what every hosting module accepts: the cloud-neutral app contract
  modules/azure-container-app/    an app on Azure Container Apps, with sign-in, identity and a budget
  modules/google-cloud-run/       the same contract on Google Cloud Run, with IAP and a billing budget
  azure/platform/                 the cloud team's root: landing zones, shared environment, deploy
                                  identities, policy, sign-in registration, state storage
  azure/app/                      the root an app pipeline runs: one app into its tier's landing zone
```

Nothing is typed twice. Regions, tags and tiers come from `standards/` through `chp infra platform`. Each app's contract comes from its `app.manifest.yaml` through `chp infra app`.

## Build the platform (cloud team, once)

You need Owner on the subscription (the platform assigns roles) and permission to create app registrations in Entra ID. Sign in with `az login` first.

```sh
cd infra/azure/platform
chp infra platform > standards.auto.tfvars.json     # regions, tags, tiers from the standards
cp terraform.tfvars.example terraform.tfvars        # subscription, state account name, apps
tofu init
tofu plan
tofu apply
cp backend.tf.example backend.tf                    # then fill in the state account name
tofu init -migrate-state                            # moves state into the account it just made
```

To onboard an app, add it to `apps` in `terraform.tfvars` (its repo and tier) and apply again. That lets its pipeline deploy from its tier's GitHub environment and registers its sign-in callback.

## Deploy an app (the pipeline, each merge)

`tofu output tiers` gives each tier's values. Set them on that tier's GitHub environment, and the sign-in secret (`tofu output -raw sign_in_client_secret`) as the `CHP_ENTRA_CLIENT_SECRET` secret. The deploy then runs:

```sh
chp infra app . --image "$IMAGE" > .chp-platform/infra/azure/app/app.auto.tfvars.json
export ARM_USE_OIDC=true ARM_CLIENT_ID=<tier deploy_client_id> ARM_TENANT_ID=... ARM_SUBSCRIPTION_ID=...
export TF_VAR_target='{"resource_group_name":"rg-chp-t1","resource_group_id":"...","environment_id":"...","tenant_id":"...","sign_in_client_id":"..."}'
export TF_VAR_sign_in_client_secret="$CHP_ENTRA_CLIENT_SECRET"
tofu -chdir=.chp-platform/infra/azure/app init \
  -backend-config="resource_group_name=rg-chp-platform" -backend-config="storage_account_name=<state account>" \
  -backend-config="container_name=tfstate-t1" -backend-config="key=<app>.tfstate" -backend-config="use_azuread_auth=true"
tofu -chdir=.chp-platform/infra/azure/app apply -auto-approve
```

**Not wired in yet.** `.github/workflows/app-pipeline.yml` still deploys with the Azure CLI. Switching it to the steps above also takes away the deploy identity's need to edit the sign-in app registration, because the platform registers callbacks when an app is onboarded.

## Test without a cloud account

Each module and the platform root have tests that plan against mocked providers, so they need no credentials and create nothing:

```sh
cd infra/modules/azure-container-app && tofu init -backend=false && tofu test
cd infra/modules/google-cloud-run    && tofu init -backend=false && tofu test
cd infra/azure/platform              && tofu init -backend=false && tofu test
```

CI runs `fmt -check`, `validate` and `test` on every folder with both OpenTofu and Terraform. `npm test` checks that each module's `app` variable matches `contract/app.schema.json`, and that `chp infra platform` only writes variables the platform root declares.

## Adding a cloud

Write `modules/<cloud>-<service>/` with the same `app` variable as the others, a `target` variable for that cloud's placement, and `url`, `resource_id` and `identity` outputs. Copy a `tests/contract.tftest.hcl` from another module. The unit test picks the new module up and fails if its `app` fields drift from the contract.

## Versions

| | Version |
|---|---|
| OpenTofu or Terraform | 1.6 or later to apply; tests need OpenTofu 1.8 or Terraform 1.7 or later |
| `hashicorp/azurerm` | 5.16.0 in the roots; 5.x in the module |
| `azure/azapi` | 2.14.0 in the roots; 2.x in the module (Container Apps sign-in has no azurerm resource) |
| `hashicorp/azuread` | 3.10.0 |
| `hashicorp/google` | 7.x or 8.x in the module |

Roots pin exact versions (control C10). Lock files aren't committed while the code supports both tools, because each records providers under its own registry address.
