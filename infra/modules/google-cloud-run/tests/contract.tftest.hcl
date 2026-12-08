# Offline tests: mocked provider, no Google Cloud account. `tofu test` or `terraform test`.
# The same app contract as the Azure module's tests: that's the point.

mock_provider "google" {}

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
    project         = "chp-example"
    region          = "australia-southeast1"
    staff_domain    = "example.edu"
    billing_account = "000000-000000-000000"
  }
}

run "hosts_the_same_contract" {
  command = plan

  assert {
    condition     = google_cloud_run_v2_service.this.name == "starter-web-app" && google_cloud_run_v2_service.this.location == "australia-southeast1"
    error_message = "The service should be named from the contract and placed in the target region."
  }
  assert {
    condition     = google_cloud_run_v2_service.this.template[0].containers[0].image == var.app.image
    error_message = "The container should run the image the pipeline built."
  }
  assert {
    condition     = google_service_account.app.account_id == "chp-starter-web-app"
    error_message = "The app should run as its own service account."
  }
  assert {
    condition     = google_cloud_run_v2_service.this.iap_enabled == true
    error_message = "Sign-in (C01) should be on through Identity-Aware Proxy."
  }
  assert {
    condition     = google_cloud_run_v2_service.this.labels["owner"] == "alex_chen_example_edu" && google_cloud_run_v2_service.this.labels["managedby"] == "chp"
    error_message = "Tags should be reshaped to Google's label rules."
  }
  assert {
    condition     = length(google_monitoring_notification_channel.owner) == 2
    error_message = "Each budget contact should get a notification channel."
  }
}

run "refuses_public_paths" {
  command = plan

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
      env          = {}
      tags         = { app = "starter-web-app" }
      sign_in      = { required = true, public_paths = ["/public"] }
      budget       = { monthly_aud = 20, contacts = ["alex.chen@example.edu"] }
    }
  }

  expect_failures = [google_cloud_run_v2_service.this]
}
