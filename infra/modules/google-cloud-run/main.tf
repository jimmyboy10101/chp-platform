# The same CHP app contract on Google Cloud Run. It exists to show that the
# contract isn't Azure-shaped: an app moves clouds by changing which module the
# pipeline applies, not by changing the app. It validates but hasn't been run
# against Google Cloud. See infra/README.md for what's missing.

terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 7.0, < 9.0"
    }
  }
}

variable "app" {
  description = "The app to host, as written by chp infra app (infra/contract/app.schema.json)."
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

variable "target" {
  description = "Google placement: project, region (australia-southeast1 or australia-southeast2 for C06), the staff domain allowed through sign-in and the billing account that holds budgets."
  type = object({
    project         = string
    region          = string
    staff_domain    = string
    billing_account = string
  })
}

locals {
  # Google labels allow only lowercase letters, digits, _ and -, up to 63
  # characters, so tags like owner=alex.chen@example.edu are reshaped.
  labels = {
    for k, v in var.app.tags :
    substr(replace(lower(k), "/[^a-z0-9_-]/", "_"), 0, 63) => substr(replace(lower(v), "/[^a-z0-9_-]/", "_"), 0, 63)
  }
}

# The app's own identity, instead of the project's default compute account.
# The connector gateway grants data access to it (C03, C04).
resource "google_service_account" "app" {
  project      = var.target.project
  account_id   = replace(substr("chp-${var.app.name}", 0, 30), "/-+$/", "")
  display_name = "CHP app ${var.app.name}"
}

resource "google_cloud_run_v2_service" "this" {
  name                = var.app.name
  project             = var.target.project
  location            = var.target.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  labels              = local.labels
  deletion_protection = false
  # Identity-Aware Proxy signs users in before requests reach the app.
  iap_enabled = var.app.sign_in.required

  template {
    labels          = local.labels
    service_account = google_service_account.app.email
    # Below one vCPU, Cloud Run serves one request at a time per instance.
    max_instance_request_concurrency = var.app.cpu < 1 ? 1 : 80

    scaling {
      min_instance_count = var.app.min_replicas
      max_instance_count = var.app.max_replicas
    }

    containers {
      image = var.app.image

      ports {
        container_port = var.app.port
      }

      resources {
        limits = {
          cpu    = tostring(var.app.cpu)
          memory = "${floor(var.app.memory_gi * 1024)}Mi"
        }
        cpu_idle = true
      }

      dynamic "env" {
        for_each = var.app.env
        content {
          name  = env.key
          value = env.value
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = length(var.app.sign_in.public_paths) == 0
      error_message = "Identity-Aware Proxy can't leave individual paths public; serve them from a separate service."
    }
  }
}

# Only staff get through sign-in.
resource "google_iap_web_cloud_run_service_iam_member" "staff" {
  count                  = var.app.sign_in.required ? 1 : 0
  project                = var.target.project
  location               = var.target.region
  cloud_run_service_name = google_cloud_run_v2_service.this.name
  role                   = "roles/iap.httpsResourceAccessor"
  member                 = "domain:${var.target.staff_domain}"
}

# The app's budget, filtered by its app label: email the owners at 80% of
# actual spend and when the forecast passes the budget.
resource "google_monitoring_notification_channel" "owner" {
  for_each     = toset(var.app.budget.contacts)
  project      = var.target.project
  display_name = "${var.app.name} budget: ${each.value}"
  type         = "email"
  labels = {
    email_address = each.value
  }
}

resource "google_billing_budget" "this" {
  billing_account = var.target.billing_account
  display_name    = "budget-${var.app.name}"

  budget_filter {
    projects = ["projects/${var.target.project}"]
    labels = {
      app = local.labels["app"]
    }
  }

  amount {
    specified_amount {
      currency_code = "AUD"
      units         = tostring(ceil(var.app.budget.monthly_aud))
    }
  }

  threshold_rules {
    threshold_percent = 0.8
  }

  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }

  all_updates_rule {
    monitoring_notification_channels = [for c in google_monitoring_notification_channel.owner : c.id]
    disable_default_iam_recipients   = true
  }
}

output "url" {
  description = "Where the app answers."
  value       = google_cloud_run_v2_service.this.uri
}

output "resource_id" {
  description = "The Cloud Run service's ID."
  value       = google_cloud_run_v2_service.this.id
}

output "identity" {
  description = "The app's service account, for the connector gateway to grant access to."
  value       = google_service_account.app.email
}
