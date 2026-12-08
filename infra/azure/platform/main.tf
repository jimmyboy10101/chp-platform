locals {
  tags = { managedBy = "chp", app = "chp-platform" }

  # Every policy assignment scope: the shared group and each tier's landing zone.
  policy_scopes = merge(
    { platform = azurerm_resource_group.platform.id },
    { for k, rg in azurerm_resource_group.tier : k => rg.id },
  )

  # One "require this tag" assignment per tier and required tag.
  tier_tags = {
    for pair in setproduct(keys(var.tiers), var.required_tags) :
    "${pair[0]}-${pair[1]}" => { tier = pair[0], tag = pair[1] }
  }
}

# ---------------------------------------------------------------- groups

resource "azurerm_resource_group" "platform" {
  name     = "rg-chp-platform"
  location = var.location
  tags     = local.tags

  lifecycle {
    precondition {
      condition     = contains(var.allowed_locations, var.location)
      error_message = "location ${var.location} isn't one of the allowed regions (${join(", ", var.allowed_locations)}), so nothing is created (C06)."
    }
  }
}

resource "azurerm_resource_group" "tier" {
  for_each = var.tiers
  name     = each.value.resource_group
  location = var.location
  tags     = merge(local.tags, { tier = each.key })
}

# ---------------------------------------------------------------- hosting

resource "azurerm_log_analytics_workspace" "this" {
  name                = "log-chp"
  location            = var.location
  resource_group_name = azurerm_resource_group.platform.name
  sku                 = "PerGB2018"
  retention_in_days   = var.log_retention_days
  tags                = local.tags
}

# One shared consumption environment. Apps scale to zero, so an idle app costs nothing.
resource "azurerm_container_app_environment" "this" {
  name                       = var.environment_name
  location                   = var.location
  resource_group_name        = azurerm_resource_group.platform.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.this.id
  tags                       = local.tags
}

# ---------------------------------------------------------------- deploy identities

# One identity per tier. A T1 pipeline can't touch a T3 landing zone.
resource "azurerm_user_assigned_identity" "deploy" {
  for_each            = var.tiers
  name                = "id-chp-deploy-${lower(each.key)}"
  location            = var.location
  resource_group_name = azurerm_resource_group.platform.name
  tags                = merge(local.tags, { tier = each.key })
}

# Each onboarded app's pipeline may sign in as its tier's identity, but only
# from that tier's GitHub environment, which carries the tier's approvals.
resource "azurerm_federated_identity_credential" "app" {
  for_each                  = var.apps
  name                      = "github-${each.key}"
  user_assigned_identity_id = azurerm_user_assigned_identity.deploy[each.value.tier].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = "https://token.actions.githubusercontent.com"
  subject                   = "repo:${each.value.repo}:environment:${var.tiers[each.value.tier].environment}"

  lifecycle {
    precondition {
      condition     = contains(keys(var.tiers), each.value.tier)
      error_message = "App ${each.key} has tier ${each.value.tier}; use one of ${join(", ", keys(var.tiers))}."
    }
  }
}

# Least privilege: manage apps in its own landing zone, place them in the shared
# environment (nothing else there), and read and write its own tier's state.
# Custom roles are defined at a resource group or above; this one is only
# ever assigned on the environment itself (below).
resource "azurerm_role_definition" "use_environment" {
  name        = "CHP deploy: place apps in the shared environment"
  scope       = azurerm_resource_group.platform.id
  description = "Read the shared Container Apps environment and create apps in it. Nothing else."

  permissions {
    actions = [
      "Microsoft.App/managedEnvironments/read",
      "Microsoft.App/managedEnvironments/join/action",
    ]
  }

  assignable_scopes = [azurerm_resource_group.platform.id]
}

resource "azurerm_role_assignment" "landing_zone" {
  for_each             = var.tiers
  scope                = azurerm_resource_group.tier[each.key].id
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.deploy[each.key].principal_id
}

resource "azurerm_role_assignment" "environment" {
  for_each           = var.tiers
  scope              = azurerm_container_app_environment.this.id
  role_definition_id = azurerm_role_definition.use_environment.role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.deploy[each.key].principal_id
}

resource "azurerm_role_assignment" "state" {
  for_each             = var.tiers
  scope                = azurerm_storage_container.state[each.key].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.deploy[each.key].principal_id
}

# ---------------------------------------------------------------- state

# State holds secrets (the sign-in client secret), so each tier gets its own
# container, keys are off and versions are kept for 30 days. Geo-redundant
# storage stays in Australia (Australia East pairs with Australia Southeast).
resource "azurerm_storage_account" "state" {
  name                            = var.state_storage_account
  location                        = var.location
  resource_group_name             = azurerm_resource_group.platform.name
  account_tier                    = "Standard"
  account_replication_type        = "GRS"
  min_tls_version                 = "TLS1_2"
  shared_access_key_enabled       = false
  allow_nested_items_to_be_public = false
  tags                            = local.tags

  blob_properties {
    versioning_enabled = true
    delete_retention_policy {
      days = 30
    }
  }
}

resource "azurerm_storage_container" "state" {
  for_each              = var.tiers
  name                  = "tfstate-${lower(each.key)}"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"
}

# This root's own state. No deploy identity can read it.
resource "azurerm_storage_container" "platform_state" {
  name                  = "tfstate-platform"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"
}

# ---------------------------------------------------------------- policy

# The pipeline checks regions and tags before deploy; Azure Policy refuses
# anything that slips past it, including changes made by hand.
data "azurerm_policy_definition" "allowed_locations" {
  display_name = "Allowed locations"
}

data "azurerm_policy_definition" "require_tag" {
  display_name = "Require a tag on resources"
}

resource "azurerm_resource_group_policy_assignment" "allowed_locations" {
  for_each             = local.policy_scopes
  name                 = "chp-allowed-locations"
  display_name         = "CHP: Australian regions only (C06)"
  resource_group_id    = each.value
  policy_definition_id = data.azurerm_policy_definition.allowed_locations.id
  parameters = jsonencode({
    listOfAllowedLocations = { value = var.allowed_locations }
  })
}

resource "azurerm_resource_group_policy_assignment" "require_tag" {
  for_each             = local.tier_tags
  name                 = "chp-require-tag-${each.value.tag}"
  display_name         = "CHP: require the ${each.value.tag} tag (C18)"
  resource_group_id    = azurerm_resource_group.tier[each.value.tier].id
  policy_definition_id = data.azurerm_policy_definition.require_tag.id
  parameters = jsonencode({
    tagName = { value = each.value.tag }
  })
}

# ---------------------------------------------------------------- sign-in

# One Entra app registration signs staff in to every CHP app (C01). Its
# callbacks follow the onboarded apps, so nothing is added by hand.
resource "azuread_application" "sign_in" {
  display_name     = "CHP app sign-in"
  sign_in_audience = "AzureADMyOrg"

  web {
    redirect_uris = [
      for name in sort(keys(var.apps)) :
      "https://${name}.${azurerm_container_app_environment.this.default_domain}/.auth/login/aad/callback"
    ]
    implicit_grant {
      id_token_issuance_enabled = true
    }
  }
}

resource "azuread_service_principal" "sign_in" {
  client_id = azuread_application.sign_in.client_id
}

resource "azuread_application_password" "sign_in" {
  application_id = azuread_application.sign_in.id
  display_name   = "Container Apps sign-in"
}
