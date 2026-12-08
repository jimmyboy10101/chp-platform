data "azurerm_client_config" "current" {}

output "environment_id" {
  description = "The shared Container Apps environment."
  value       = azurerm_container_app_environment.this.id
}

output "environment_default_domain" {
  description = "Apps answer at https://<app>.<this domain>."
  value       = azurerm_container_app_environment.this.default_domain
}

output "tenant_id" {
  value = data.azurerm_client_config.current.tenant_id
}

output "sign_in_client_id" {
  description = "Client ID of the sign-in app registration."
  value       = azuread_application.sign_in.client_id
}

output "sign_in_client_secret" {
  description = "Secret for the sign-in app registration. Store it as the CHP_ENTRA_CLIENT_SECRET secret in GitHub."
  value       = azuread_application_password.sign_in.value
  sensitive   = true
}

output "state_storage_account" {
  value = azurerm_storage_account.state.name
}

# What each tier's GitHub environment needs, so the app pipeline can sign in
# and find its landing zone and state.
output "tiers" {
  description = "Per tier: the GitHub environment and the values its variables take."
  value = {
    for k, t in var.tiers : k => {
      github_environment  = t.environment
      deploy_client_id    = azurerm_user_assigned_identity.deploy[k].client_id
      resource_group_name = azurerm_resource_group.tier[k].name
      resource_group_id   = azurerm_resource_group.tier[k].id
      state_container     = azurerm_storage_container.state[k].name
    }
  }
}

output "apps" {
  description = "Onboarded apps and the identity subject each one's pipeline signs in with."
  value = {
    for name, a in var.apps : name => {
      tier    = a.tier
      subject = azurerm_federated_identity_credential.app[name].subject
      url     = "https://${name}.${azurerm_container_app_environment.this.default_domain}"
    }
  }
}
