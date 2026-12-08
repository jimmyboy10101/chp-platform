# Offline tests: mocked providers, no Azure account. `tofu test` or `terraform test`.
# The standards values are what `chp infra platform` writes.

# The providers still check ID formats, so mocked IDs look like real ones.
mock_provider "azurerm" {
  mock_data "azurerm_policy_definition" {
    defaults = {
      id = "/providers/Microsoft.Authorization/policyDefinitions/00000000-0000-0000-0000-00000000000a"
    }
  }
  mock_resource "azurerm_resource_group" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-mock"
    }
  }
  mock_resource "azurerm_log_analytics_workspace" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.OperationalInsights/workspaces/log-chp"
    }
  }
  mock_resource "azurerm_container_app_environment" {
    defaults = {
      id             = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.App/managedEnvironments/cae-chp"
      default_domain = "calm-sea-0a1b2c3d.australiaeast.azurecontainerapps.io"
    }
  }
  mock_resource "azurerm_user_assigned_identity" {
    defaults = {
      id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-chp-deploy-mock"
      principal_id = "00000000-0000-0000-0000-00000000000b"
      client_id    = "00000000-0000-0000-0000-00000000000c"
    }
  }
  mock_resource "azurerm_role_definition" {
    defaults = {
      role_definition_resource_id = "/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleDefinitions/00000000-0000-0000-0000-00000000000d"
    }
  }
  mock_resource "azurerm_storage_account" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.Storage/storageAccounts/stchpstatetest"
    }
  }
  mock_resource "azurerm_storage_container" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.Storage/storageAccounts/stchpstatetest/blobServices/default/containers/tfstate-mock"
    }
  }
}

mock_provider "azuread" {
  mock_resource "azuread_application" {
    defaults = {
      id        = "/applications/00000000-0000-0000-0000-00000000000e"
      client_id = "00000000-0000-0000-0000-00000000000f"
    }
  }
}

variables {
  subscription_id       = "00000000-0000-0000-0000-000000000000"
  state_storage_account = "stchpstatetest"
  location              = "australiaeast"
  allowed_locations     = ["australiaeast", "australiasoutheast"]
  required_tags         = ["app", "owner", "costCentre", "tier", "dataClassification"]
  environment_name      = "cae-chp"
  tiers = {
    T0 = { name = "Sandbox", resource_group = "rg-chp-t0", environment = "chp-t0" }
    T1 = { name = "Team", resource_group = "rg-chp-t1", environment = "chp-t1" }
    T2 = { name = "Department", resource_group = "rg-chp-t2", environment = "chp-t2" }
    T3 = { name = "Enterprise", resource_group = "rg-chp-t3", environment = "chp-t3" }
  }
  apps = {
    "leave-tracker"   = { repo = "example-org/leave-tracker", tier = "T1" }
    "wellbeing-forms" = { repo = "example-org/wellbeing-forms", tier = "T2" }
  }
}

run "builds_the_landing_zones" {
  assert {
    condition     = length(azurerm_resource_group.tier) == 4 && azurerm_resource_group.tier["T2"].name == "rg-chp-t2"
    error_message = "There should be one landing zone per tier, named from the standards."
  }
  assert {
    condition     = length(azurerm_resource_group_policy_assignment.allowed_locations) == 5
    error_message = "The region policy (C06) should cover the platform group and every landing zone."
  }
  assert {
    condition     = length(azurerm_resource_group_policy_assignment.require_tag) == 20
    error_message = "Each landing zone should require each of the five tags (C18)."
  }
  assert {
    condition     = length(azurerm_user_assigned_identity.deploy) == 4
    error_message = "Each tier should have its own deploy identity."
  }
}

run "onboards_apps" {
  assert {
    condition     = azurerm_federated_identity_credential.app["wellbeing-forms"].subject == "repo:example-org/wellbeing-forms:environment:chp-t2"
    error_message = "An app's pipeline should sign in only from its tier's GitHub environment."
  }
  assert {
    condition     = contains(azuread_application.sign_in.web[0].redirect_uris, "https://leave-tracker.calm-sea-0a1b2c3d.australiaeast.azurecontainerapps.io/.auth/login/aad/callback")
    error_message = "Each onboarded app's sign-in callback should be registered."
  }
}

run "refuses_a_region_outside_the_standards" {
  command = plan

  variables {
    location = "westus2"
  }

  expect_failures = [azurerm_resource_group.platform]
}

run "refuses_an_unknown_tier" {
  command = plan

  variables {
    apps = { "odd-one" = { repo = "example-org/odd-one", tier = "T9" } }
  }

  expect_failures = [azurerm_federated_identity_credential.app]
}
