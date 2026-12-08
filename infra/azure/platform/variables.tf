# Most values come from the standards: run `chp infra platform > standards.auto.tfvars.json`
# so regions, tags and tiers are never typed twice. The cloud team sets the rest
# in their own terraform.tfvars (see terraform.tfvars.example).

variable "subscription_id" {
  description = "Azure subscription for the platform."
  type        = string
}

variable "location" {
  description = "Primary region. Must be one of allowed_locations."
  type        = string
  default     = "australiaeast"
}

variable "allowed_locations" {
  description = "Regions resources may use (C06). From standards/platform.yaml."
  type        = list(string)
}

variable "required_tags" {
  description = "Tags every app resource must carry (C18). From standards/platform.yaml."
  type        = list(string)
}

variable "tiers" {
  description = "Landing zone per tier. From standards/tiers.yaml."
  type = map(object({
    name           = string
    resource_group = string
    environment    = string
  }))
}

variable "environment_name" {
  description = "Name of the shared Container Apps environment. From standards/platform.yaml."
  type        = string
}

variable "log_retention_days" {
  description = "Days Log Analytics keeps logs. 31 are included in the ingestion price."
  type        = number
  default     = 31
}

variable "state_storage_account" {
  description = "Globally unique name for the storage account that holds OpenTofu or Terraform state."
  type        = string
}

variable "apps" {
  description = <<-EOT
    Apps allowed to deploy, by name: the GitHub repo (owner/name) and tier.
    Adding an app here is how the cloud team onboards it. It lets that repo's
    pipeline deploy, from its tier's GitHub environment only, and registers its
    sign-in callback.
  EOT
  type = map(object({
    repo = string
    tier = string
  }))
  default = {}
}
