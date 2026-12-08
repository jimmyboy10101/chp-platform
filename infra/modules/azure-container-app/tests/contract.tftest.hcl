# Offline tests: mocked providers, no Azure account. `tofu test` or `terraform test`.
# The app is what `chp infra app` writes for the template app.

# OpenTofu fills computed values with random strings during plan, and providers
# check ID formats, so IDs that feed other resources are given a real shape.
mock_provider "azurerm" {
  mock_resource "azurerm_container_app" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-t1/providers/Microsoft.App/containerApps/starter-web-app"
    }
  }
}
mock_provider "azapi" {}

variables {
  app = {
    name         = "starter-web-app"
    tier         = "T1"
    image        = "ghcr.io/example-org/starter-web-app@sha256:0123456789abcdef"
    port         = 8080
    cpu          = 0.25
    memory_gi    = 0.5
    min_replicas = 0
    max_replicas = 2
    env          = { NODE_ENV = "production", CHP_APP_NAME = "starter-web-app" }
    tags         = { app = "starter-web-app", owner = "alex.chen@example.edu", tier = "T1", managedBy = "chp" }
    sign_in      = { required = true, public_paths = [] }
    budget       = { monthly_aud = 20, contacts = ["alex.chen@example.edu", "sam.lee@example.edu"] }
  }
  target = {
    resource_group_name = "rg-chp-t1"
    resource_group_id   = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-t1"
    environment_id      = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-chp-platform/providers/Microsoft.App/managedEnvironments/cae-chp"
    tenant_id           = "00000000-0000-0000-0000-000000000000"
    sign_in_client_id   = "11111111-1111-1111-1111-111111111111"
  }
  sign_in_client_secret = "test-only-not-a-secret"
  budget_start          = "2026-12-01T00:00:00Z"
}

run "hosts_the_contract" {
  command = plan

  assert {
    condition     = azurerm_container_app.this.name == "starter-web-app" && azurerm_container_app.this.resource_group_name == "rg-chp-t1"
    error_message = "The app should be named from the contract and placed in its tier's landing zone."
  }
  assert {
    condition     = azurerm_container_app.this.template[0].container[0].image == var.app.image
    error_message = "The container should run the image the pipeline built."
  }
  assert {
    condition     = azurerm_container_app.this.template[0].min_replicas == 0 && azurerm_container_app.this.template[0].max_replicas == 2
    error_message = "Replica limits should come from the contract."
  }
  assert {
    condition     = azurerm_container_app.this.ingress[0].target_port == 8080
    error_message = "Ingress should send traffic to the contract's port."
  }
  assert {
    condition     = azurerm_container_app.this.tags["owner"] == "alex.chen@example.edu"
    error_message = "Tags (C18) should pass through unchanged on Azure."
  }
  assert {
    condition     = azurerm_container_app.this.identity[0].type == "SystemAssigned"
    error_message = "The app should get its own managed identity for the connector gateway."
  }
  assert {
    condition     = length(azapi_resource.sign_in) == 1
    error_message = "Sign-in (C01) should be configured when the contract requires it."
  }
  assert {
    condition     = azurerm_consumption_budget_resource_group.this.amount == 20
    error_message = "The budget should match the contract."
  }
}

run "refuses_sign_in_without_its_secret" {
  command = plan

  variables {
    sign_in_client_secret = null
  }

  expect_failures = [azurerm_container_app.this]
}
