---
name: chp-handling-secrets
description: Handle API keys, passwords, tokens, certificates and connection strings safely in a Citizen Hosting Pipeline app. Use whenever code needs a credential, someone pastes a key into the chat, or a check reports a possible secret (control C03).
---

# Handling secrets

Repositories never hold credentials. Once a secret is committed it stays in git history, so the only fix is to rotate it.

## Order of preference

1. **No secret at all: managed identity.** The platform gives every app a managed identity. Connectors and approved Azure services (Azure OpenAI, Storage, Key Vault) accept it, so the code needs no key. Use `DefaultAzureCredential` from `@azure/identity` if you need a token yourself (ask the person before adding the dependency).
2. **Key Vault reference.** When a third-party service needs a key, the person asks the platform team to put it in Key Vault. The platform exposes it to the app as an environment variable. Code reads `process.env.NAME` at run time and fails with a clear message if it is missing.
3. **Locally:** put development values in `dev.env` only if they are harmless (like `CHP_DEV_PRINCIPAL=true`). Real keys go in `.env.local`, which is git-ignored, and are never shared.

## If someone pastes a key into the chat

Don't write it into any file. Tell them it should go into Key Vault, and that if it was shared anywhere else it should be rotated. Write the code to read it from `process.env`.

## If the secrets check fails

1. Remove the value from the file and replace it with a `process.env` read.
2. Tell the person the credential must be rotated by whoever issued it, because it may already be in git history. Don't try to rewrite history yourself.
3. Run `check_repo` again.

## Never

- Commit `.env` files, private keys, certificates or connection strings with `AccountKey=` or `SharedAccessKey=`.
- Log secrets, tokens or authorization headers.
- Turn off a check or add an allowlist entry to make a real secret pass.
