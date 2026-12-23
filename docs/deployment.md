# Deployment

## Release an image

Each push to `main` publishes `ghcr.io/linagora/twake-webhook-gateway:latest`. A release publishes the
version tag too, and a GitHub release:

1. On `main`, set the version in `package.json` and `package-lock.json`, and commit it as
   `chore(release): Bump the version to <version>`.
2. Tag that commit and push the tag:

   ```bash
   git tag v0.3.0 && git push origin v0.3.0
   ```

The release workflow refuses a tag that is not on `main` or does not match `package.json`. Deploy a version
tag, never `latest`.

## What it needs

- **RabbitMQ:** a user for the gateway, whose URL goes in `AMQP_URL`. The exchanges it reads must exist:
  `activity`, and `auth` and `b2b` when they are set. It never declares them. It declares and binds its own
  queue, `twake-webhook-gateway`, and its dead letter exchange and queue, `twake-webhook-gateway.dlx` and
  `twake-webhook-gateway.dlq`.
- **Postgres:** a database and its two roles, see [Database](configuration.md#database). Each start migrates.
- **SSO:** a confidential client `twake-webhook-gateway`, and its client id added to the audiences of the
  tokens of each consumer, see [SSO](configuration.md#sso).
- **Secrets:** `AMQP_URL`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `OIDC_CLIENT_SECRET` and
  `SECRET_ENCRYPTION_KEY`. Generate the key once and keep it: a new key makes every subscription
  undeliverable.
- **The apps:** each app in `PUBLISHERS` publishes its CloudEvents to `activity` with its `source`, and with its broker user as the AMQP `user-id` when `PUBLISHERS` names that user.
- **The consumers:** they reach the gateway's API on its service, and the gateway reaches their webhook URLs,
  which `ALLOWED_URL_PREFIXES` lists. The gateway needs no ingress when its consumers run in the same cluster.

## Helm

The chart is `linagora/twake-webhook-gateway`, in the Linagora Helm repository. Its values map to the
[configuration](configuration.md):

```yaml
deployment:
  image:
    tag: '0.2.0'

config:
  rabbitmq:
    url: amqp://twake-webhook-gateway:…@rabbitmq:5672
  sources:
    authExchange: auth
    b2bExchange: b2b
  publishers:
    tasks:
      source: twake://tasks
  database:
    url: postgres://twake_webhook_gateway:…@postgres/twake_webhook_gateway
    migrationUrl: postgres://twake_webhook_gateway_owner:…@postgres/twake_webhook_gateway
  oidc:
    issuer: https://sso.example.com/
    clientId: twake-webhook-gateway
    clientSecret: …
  allowedUrlPrefixes:
    - https://n8n.example.com/webhook/
    - https://n8n.example.com/webhook-test/
  secretEncryptionKey: …
```

- Set `deployment.image.tag`: the chart's `appVersion` can be older than the latest release.
- The chart puts the secrets of `config` in a Secret it creates. To keep them out of the values, set
  `existingSecret.name` to a Secret that holds the five variables above.
- `ingress` exposes the API to consumers outside the cluster, and `metrics.serviceMonitor` the metrics to a
  Prometheus operator.
- Several replicas share the queue and the deliveries, see [Scaling](operations.md#scaling).

## Check

1. The pod is ready: `GET /health/ready` answers 200.
2. The log of the start names the queue, the exchanges and the apps: `consuming from RabbitMQ`.
3. A consumer subscribes, and an event of one of the apps reaches its URL, see [API](api.md).
