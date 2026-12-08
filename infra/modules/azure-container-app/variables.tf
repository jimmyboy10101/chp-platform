# The app, in the cloud-neutral contract (infra/contract/app.schema.json).
# `chp infra app` writes it from the manifest. Every hosting module takes the
# same object; a test keeps the fields in step with the schema.
variable "app" {
  description = "The app to host, as written by chp infra app."
  type = object({
    name         = string
    tier         = string
    image        = string
    port         = number
    cpu          = number
    memory_gi    = number
    min_replicas = number
    max_replicas = number
    env          = map(string)
    tags         = map(string)
    sign_in = object({
      required     = bool
      public_paths = list(string)
    })
    budget = object({
      monthly_aud = number
      contacts    = list(string)
    })
  })
}

# Where the app goes in Azure. These come from the platform root's outputs
# (infra/azure/platform), not from the app.
variable "target" {
  description = "Azure placement: the tier's resource group, the shared environment and the sign-in app registration."
  type = object({
    resource_group_name = string
    resource_group_id   = string
    environment_id      = string
    tenant_id           = string
    sign_in_client_id   = string
    registry = optional(object({
      server   = string
      username = string
    }))
  })
}

variable "sign_in_client_secret" {
  description = "Client secret of the sign-in app registration. Needed when sign_in.required is true."
  type        = string
  default     = null
  sensitive   = true
}

variable "registry_password" {
  description = "Password for target.registry, when the image is in a private registry."
  type        = string
  default     = null
  sensitive   = true
}

variable "budget_start" {
  description = "First day of the budget, as YYYY-MM-01T00:00:00Z. Defaults to the start of the month the budget is created."
  type        = string
  default     = null
}
