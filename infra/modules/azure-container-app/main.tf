# One CHP app on Azure Container Apps: the container app, Entra sign-in in
# front of it (C01, C12) and a budget that emails the owners (C18).
# Everything Azure-specific about hosting an app lives in this module.

terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = ">= 5.0, < 6.0"
    }
    azapi = {
      source  = "Azure/azapi"
      version = ">= 2.0, < 3.0"
    }
  }
}

locals {
  # The secret name the Container Apps sign-in feature expects.
  sign_in_secret  = "microsoft-provider-authentication-secret"
  registry_secret = "registry-password"
  budget_start    = coalesce(var.budget_start, formatdate("YYYY-MM-01'T'00:00:00Z", plantimestamp()))
}

resource "azurerm_container_app" "this" {
  name                         = var.app.name
  container_app_environment_id = var.target.environment_id
  resource_group_name          = var.target.resource_group_name
  revision_mode                = "Single"
  tags                         = var.app.tags

  # The app's own identity. The connector gateway grants data access to it, so
  # the app never holds a key (C03, C04).
  identity {
    type = "SystemAssigned"
  }

  dynamic "secret" {
    for_each = var.app.sign_in.required ? [1] : []
    content {
      name  = local.sign_in_secret
      value = var.sign_in_client_secret
    }
  }

  dynamic "secret" {
    for_each = var.target.registry != null ? [1] : []
    content {
      name  = local.registry_secret
      value = var.registry_password
    }
  }

  dynamic "registry" {
    for_each = var.target.registry != null ? [var.target.registry] : []
    content {
      server               = registry.value.server
      username             = registry.value.username
      password_secret_name = local.registry_secret
    }
  }

  ingress {
    external_enabled = true
    target_port      = var.app.port
    transport        = "auto"
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = var.app.min_replicas
    max_replicas = var.app.max_replicas

    container {
      name   = var.app.name
      image  = var.app.image
      cpu    = var.app.cpu
      memory = "${var.app.memory_gi}Gi"

      dynamic "env" {
        for_each = var.app.env
        content {
          name  = env.key
          value = env.value
        }
      }

      liveness_probe {
        transport = "HTTP"
        port      = var.app.port
        path      = "/health"
      }
    }
  }

  lifecycle {
    precondition {
      condition     = !var.app.sign_in.required || var.sign_in_client_secret != null
      error_message = "This app needs sign-in, so pass sign_in_client_secret (the platform's sign-in app registration secret)."
    }
    precondition {
      condition     = var.target.registry == null || var.registry_password != null
      error_message = "target.registry is set, so pass registry_password."
    }
  }
}

# Sign-in with Entra ID before any request reaches the app. azurerm has no
# block for this, so it goes straight to the Container Apps API.
resource "azapi_resource" "sign_in" {
  count     = var.app.sign_in.required ? 1 : 0
  type      = "Microsoft.App/containerApps/authConfigs@2024-03-01"
  name      = "current"
  parent_id = azurerm_container_app.this.id
  body = {
    properties = {
      platform = { enabled = true }
      globalValidation = {
        unauthenticatedClientAction = "RedirectToLoginPage"
        redirectToProvider          = "azureactivedirectory"
        excludedPaths               = var.app.sign_in.public_paths
      }
      identityProviders = {
        azureActiveDirectory = {
          enabled = true
          registration = {
            clientId                = var.target.sign_in_client_id
            clientSecretSettingName = local.sign_in_secret
            openIdIssuer            = "https://login.microsoftonline.com/${var.target.tenant_id}/v2.0"
          }
        }
      }
      httpSettings = { requireHttps = true }
    }
  }
}

# The app's budget: Azure emails the owner and backup at 80% of actual spend
# and when the month's forecast passes the budget. Budgets alert; they don't stop anything.
resource "azurerm_consumption_budget_resource_group" "this" {
  name              = "budget-${var.app.name}"
  resource_group_id = var.target.resource_group_id
  amount            = var.app.budget.monthly_aud
  time_grain        = "Monthly"

  time_period {
    start_date = local.budget_start
  }

  filter {
    tag {
      name   = "app"
      values = [var.app.name]
    }
  }

  notification {
    enabled        = true
    threshold      = 80
    operator       = "GreaterThan"
    threshold_type = "Actual"
    contact_emails = var.app.budget.contacts
  }

  notification {
    enabled        = true
    threshold      = 100
    operator       = "GreaterThan"
    threshold_type = "Forecasted"
    contact_emails = var.app.budget.contacts
  }

  lifecycle {
    ignore_changes = [time_period]
  }
}
