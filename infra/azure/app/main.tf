# Deploys one app into its tier's landing zone. The app pipeline runs it with
# OpenTofu; Terraform works too. Nothing here is app-specific:
#   app     from `chp infra app . --image <ref>` (the cloud-neutral contract)
#   target  from the tier's GitHub environment variables (the platform root's outputs)
#   secrets from GitHub secrets, as TF_VAR_sign_in_client_secret and TF_VAR_registry_password
# The pipeline signs in with OIDC (ARM_USE_OIDC=true) and points the backend at
# the tier's state container with -backend-config.

terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "5.16.0"
    }
    azapi = {
      source  = "azure/azapi"
      version = "2.14.0"
    }
  }
  backend "azurerm" {}
}

provider "azurerm" {
  features {}
  storage_use_azuread = true
}

provider "azapi" {}

variable "app" {
  description = "The app contract (infra/contract/app.schema.json)."
  type        = any
}

variable "target" {
  description = "The tier's landing zone, shared environment and sign-in registration."
  type        = any
}

variable "sign_in_client_secret" {
  type      = string
  sensitive = true
  default   = null
}

variable "registry_password" {
  type      = string
  sensitive = true
  default   = null
}

module "app" {
  source                = "../../modules/azure-container-app"
  app                   = var.app
  target                = var.target
  sign_in_client_secret = var.sign_in_client_secret
  registry_password     = var.registry_password
}

output "url" {
  value = module.app.url
}

output "identity" {
  description = "The app's managed identity, for the connector gateway."
  value       = module.app.identity
}
