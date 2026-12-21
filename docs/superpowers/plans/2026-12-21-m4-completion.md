# M4 Network Security Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven development or executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Move Berkasly M4-01/M4-02 from repository-ready to evidence-backed completion by closing remaining security-test gaps, deploying the Tailscale-bound Compose configuration, and verifying the VPS network surface.

**Architecture:** Keep Tailscale on both the VPS and owner laptop. Bind Caddy's published ports to the VPS `tailscale0` IPv4, keep Postgres/Redis/Gotenberg on the Compose network, and restrict UFW managed ports to the Tailscale admin client and `tailscale0`. Preserve the current production checkout as a rollback copy until the new stack is healthy.

**Tech Stack:** Next.js, Docker Compose, Caddy, Tailscale, UFW, Oracle VCN Security List, Vitest, pnpm, GitHub Actions.

**Spec:** `docs/BACKLOG.md` M4-01/M4-02; `docs/SECURITY.md` §6; `docs/TESTING.md` §4; `CLAUDE.md` network and security rules.

## Global Constraints

- Do not expose PostgreSQL, Redis, or Gotenberg to host ports.
- Do not run a firewall change until SSH recovery through Tailscale is verified.
- Use `100.94.142.106/32` only for the currently verified owner laptop Tailscale address; re-check before applying UFW.
- Use the VPS-reported Tailscale address `100.103.3.116`, never the `.env.example` placeholder.
- Do not print or commit secrets from the VPS `.env`.
- Do not mark operational criteria complete without fresh command output.
- Oracle Security List changes require an available OCI CLI or console/API path; otherwise record that external control-plane verification remains open.

---

### Task 1: Close repository evidence gaps

**Files:**
- Modify: `apps/web/src/app/api/auth/login/route.test.ts` or the existing auth test location if the route has no route test.
- Modify: `apps/web/src/app/api/files/route.test.ts` or the existing upload test location if the route has no route test.
- Modify: `package.json` only if the security command needs the new tests.
- Modify: `docs/SECURITY.md` and `docs/BACKLOG.md` to match only tests that actually run.

**Interfaces:**
- Produce a successful login test that asserts `HttpOnly`, `Secure`, and `SameSite` cookie attributes.
- Produce a multipart upload test with filename `evil.pdf`, an `MZ` body, and rejection before retained storage.

- [ ] Locate the existing login and upload route contracts and reuse their current mocks.
- [ ] Add the two focused regression tests without adding dependencies.
- [ ] Add both tests to `test:security`.
- [ ] Run the focused tests and update checklist wording only after they pass.

### Task 2: Verify and deploy the current repository configuration

**Files:**
- Use: `docker-compose.yml`, `Caddyfile`, `.env.example`, `infra/scripts/check-network.sh`.
- Use: `/home/ubuntu/berkasly-m0-04` as the rollback source; deploy to a separate VPS checkout before switching.

**Interfaces:**
- The deployed env must contain `CADDY_BIND_IP=100.103.3.116` and the actual private MagicDNS name reported by Tailscale.
- `CADDY_BIND_IP="$bind_ip" docker compose ... config` must render only Caddy host ports.

- [ ] Read only non-secret VPS metadata and obtain the Tailscale DNS name.
- [ ] Copy the current repository excluding `.git`, `node_modules`, `.next`, local env files, and generated artifacts.
- [ ] Preserve the existing VPS `.env`, then update only `APP_DOMAIN` and `CADDY_BIND_IP` after validating the required service secrets remain present.
- [ ] Run Compose config validation and start the new stack.
- [ ] Verify Caddy, web, worker, Postgres, Redis, and Gotenberg health before changing UFW.

### Task 3: Apply and verify the network policy

**Files:**
- Use: `infra/scripts/configure-firewall.sh`.
- External: Oracle VCN Security List/NSG if OCI access is available.

**Interfaces:**
- Run `sudo bash infra/scripts/configure-firewall.sh 100.94.142.106/32` only after confirming the Tailscale SSH session is active.
- Expected UFW state: SSH from `100.94.142.106/32`; 80/443 only on `tailscale0`; deny incoming by default.

- [ ] Confirm a second Tailscale SSH command succeeds before the firewall change.
- [ ] Run the firewall script over the Tailscale SSH session.
- [ ] Verify `ss -tlnp`, `ufw status numbered`, and Compose port mappings.
- [ ] Verify `https://<MagicDNS-name>/api/health` from the laptop over Tailscale.
- [ ] Verify Postgres/Redis/Gotenberg have no host-published ports.
- [ ] If OCI control-plane access is unavailable, leave the Oracle Security List criterion explicitly unchecked.

### Task 4: Record evidence and run final checks

**Files:**
- Modify: `docs/SECURITY.md`.
- Modify: `docs/BACKLOG.md`.
- Modify: `docs/DECISIONS.md` with dated deployment evidence.

- [ ] Record exact VPS listener, UFW, Compose, Tailscale, and health-check evidence without secrets.
- [ ] Mark only criteria directly proven by fresh output.
- [ ] Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:security`, and `pnpm audit --audit-level high` after the final repository edit.
- [ ] Report unavailable checks or remaining M4-03/M4-04 scope instead of claiming full M4 release completion.
