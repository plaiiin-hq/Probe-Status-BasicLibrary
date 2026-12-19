# Plaiiin Status probes

The generic probes of [Plaiiin Status](https://plaiiin.com): 45 checks for hosts, containers,
web endpoints, databases, message brokers and the public status pages of the services you depend on.

This repository is a **probe library**. A Status server tracks it the way Claude Code tracks a plugin
marketplace: it follows the default branch, shows what is new, and never changes what runs on your
hosts until someone applies an update.

> **Where this stands.** Libraries are being built into Status right now. Until that release ships,
> these same probes still come inside the server. From that release on, a new server adds this
> library as `plaiiin`, enabled — and a server whose owner turns it off never sees these probes.

## Layout

```
library.yml          the library's name and format version (apiVersion: 1)
probes/<id>/
  probe.yml          identity, version, params, outputs, dashboard layout
  check.js           the check — runs in the Status agent's sandbox
  icon.svg           optional
  action-*.js        optional actions
  infographic/       optional SVG infographic + bindings
modules/             optional shared helpers, bundled into a probe at import (none yet)
```

The file format is documented in Status's `probe-plugin-format.md`.

## Versions

Each probe carries its **own** version in `probe.yml`, like a plugin in a marketplace:

```yaml
id: http-endpoint
version: "1.0.0"
```

- Bump it whenever a change alters what the probe does or reports: `PATCH` for a fix, `MINOR` for a
  new output or param, `MAJOR` when a param or output is renamed or removed.
- A server offers an update when a probe's `version` differs from the one it installed. A commit that
  does not bump `version` — a comment, this README — offers nothing.
- A probe without `version` is versioned by its last commit, as Claude Code does for a plugin without
  one. Every probe here declares one.

## On a server

| You do | What happens |
|---|---|
| nothing | new probes and new versions appear as offers; nothing that runs changes |
| apply an update | it becomes a new release of that probe on your server; the previous one stays one click away |
| change a probe | your change is a local release (`1.0.0+local.1`); it keeps running whatever this library does |
| turn the library off | every probe running a version from here stops on every host; your local releases keep running; turning it on restores exactly what ran |

## Security

A probe's `check.js` runs on every host whose agent is assigned it, and on an agent that is not
read-only the sandbox lets it run commands. Anyone who can push to this repository's default branch
can therefore **offer** code to those hosts. Status never applies an update on its own unless an admin
turns on auto-apply for this library — read the diff before you apply one.

Report a security problem through this repository's **Security ▸ Report a vulnerability** (GitHub private
vulnerability reporting), not in a public issue.

## Probes

| Probe | Category | What it checks |
|---|---|---|
| `bitbucket-status` | ci-cd | Monitor Bitbucket service status |
| `confluence-status` | ci-cd | Monitor Confluence service status |
| `github-actions` | ci-cd | Track GitHub Actions workflow run results for a repository |
| `jenkins` | ci-cd | Monitor Jenkins CI server health and track recent job build results |
| `jira-status` | ci-cd | Monitor Jira service status |
| `anthropic-status` | cloud | Monitor Anthropic Claude API service status |
| `cloudflare-status` | cloud | Monitor Cloudflare service status |
| `digitalocean-status` | cloud | Monitor DigitalOcean service status |
| `docker-hub` | cloud | Track Docker Hub repository activity and pull statistics |
| `github-status` | cloud | Monitor GitHub service status via their public status page |
| `google-cloud-status` | cloud | Monitor Google Cloud Platform service incidents |
| `google-workspace-status` | cloud | Monitor Google Workspace services — Gmail, Drive, Calendar, Meet, Docs |
| `npm-status` | cloud | Monitor npm service status |
| `openai-status` | cloud | Monitor OpenAI ChatGPT and API service status |
| `reddit-status` | cloud | Monitor Reddit service status |
| `statuspage` | cloud | Monitor any service using Atlassian Statuspage (GitHub, Cloudflare, etc.) |
| `vercel-status` | cloud | Monitor Vercel service status |
| `elasticsearch` | database | Check Elasticsearch cluster health status |
| `mysql-check` | database | Verify MySQL/MariaDB is accepting connections on its TCP port |
| `postgres-check` | database | Verify PostgreSQL is accepting connections on its TCP port |
| `redis` | database | Connect to Redis and verify it responds to PING |
| `demo-widgets` | infrastructure | Showcase plate that exercises every 3D widget kind with synthetic data — useful for verifying the topology view rendering pipeline. |
| `docker-services` | infrastructure | Discover and monitor all Docker containers — state, CPU, memory, network, images |
| `folder-watch` | infrastructure | List files in a folder (with optional glob + recursion) and expose prune actions. Great for log dirs, backup queues, export folders. |
| `host-metrics` | infrastructure | CPU, memory, disk, and load averages from the agent's host machine |
| `host-work` | infrastructure | Outstanding work this host needs from a person — pending updates, a required reboot, disk headroom |
| `network-scan` | infrastructure | Discovers hosts and open services on the agent's local network |
| `system-cpu` | infrastructure | CPU utilization, load averages, and per-core usage from the agent host |
| `system-disk` | infrastructure | Disk utilization per mount point from the agent host |
| `system-io` | infrastructure | I/O starvation on the agent host — the share of CPU time spent waiting on disk (iowait), processes blocked on I/O, per-disk throughput and busy share, and PSI where the kernel has it. System CPU counts iowait as idle, so a disk-starved host reads as quiet there; this is where it shows. Linux agents only. |
| `system-location` | infrastructure | Public IP address and approximate geographic location of the agent host |
| `system-memory` | infrastructure | Memory utilization, used/total bytes, and swap from the agent host |
| `rabbitmq` | messaging | Check RabbitMQ health via the Management API |
| `smtp-check` | messaging | Verify an SMTP server is accepting connections |
| `grafana` | monitoring | Monitor Grafana health and check for active Alertmanager alerts |
| `webcam` | monitoring | Display an IP camera or host webcam via snapshot URL and/or MJPEG stream |
| `lifx` | smart-home | Discover and monitor LIFX smart lights — power state, color, brightness |
| `dns-resolve` | web | Verify a domain resolves to an IP address |
| `http-endpoint` | web | Check any HTTP(S) endpoint returns a healthy status code |
| `keycloak` | web | Monitor Keycloak authentication service realm endpoint |
| `nginx-status` | web | Monitor Nginx via the stub_status module |
| `spring-boot-health` | web | Check a Spring Boot actuator health endpoint and verify UP status |
| `ssl-certificate` | web | Check SSL/TLS certificate expiry for any HTTPS endpoint |
| `tcp-port` | web | Verify a TCP port is open and accepting connections |
| `traefik` | web | Traefik reverse proxy — routes, services, middlewares, Docker labels, recent requests |

## No CI

Nothing builds or tests a push to this repository. Before every push, run the tests on your own
machine, from the repository root (Node 22 or newer):

```sh
node --test tests/*.test.js
```

| | |
|---|---|
| Where tests live | `tests/<probe id>.test.js`, at the repository root. A server reads only `library.yml`, `probes/`, `commands/` and `modules/`, so nothing in `tests/` is offered or imported |
| How a check is loaded | with `vm`, and a fake `ctx` that answers the calls the check makes: the check stays the plain script an agent runs |
| A release | the `version:` in the entry's `probe.yml` plus a `changelog` line, merged to `main`; a server then offers the update |

Tests exist for: `docker-services`.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
