output "url" {
  description = "Where the app answers. Every request goes through sign-in first."
  value       = "https://${azurerm_container_app.this.ingress[0].fqdn}"
}

output "resource_id" {
  description = "The container app's Azure resource ID."
  value       = azurerm_container_app.this.id
}

output "identity" {
  description = "The app's managed identity (principal ID), for the connector gateway to grant access to."
  value       = azurerm_container_app.this.identity[0].principal_id
}
