# The shared CHP platform on Azure, run by the cloud team with OpenTofu or
# Terraform. State is local on the first apply; then copy backend.tf.example
# to backend.tf and run `init -migrate-state` to move it into the storage
# account this root creates. Provider versions are pinned exactly (C10); see
# infra/README.md for why the lock file is not committed.

terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "5.16.0"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "3.10.0"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id     = var.subscription_id
  storage_use_azuread = true
}

provider "azuread" {}
