# CRM production readiness review

> Historical baseline before local fixes. See [LOCAL_SAAS_HANDOVER.md](LOCAL_SAAS_HANDOVER.md) for implemented changes, current checks and remaining launch requirements.

Reviewed: 6 December 2026. Verdict: **Do not launch with real customer data yet.**

This is a source review plus local build/lint/test verification. No production deployment, customer database mutation, email sending, or migrations were performed. Existing changes in `backend/src/modules/users/users.service.ts` were preserved. The backend build may update the already modified TypeScript build cache.

## Verification results

| Check | Result |
| --- | --- |
| Frontend `npm run build` | Pass. Main JS bundle 2,005.65 kB, gzip 506.22 kB; bundler warns about size. |
| Backend `npm run build` | Pass. |
| Backend `npm run lint` | Pass with 27 warnings. |
| Frontend `npm run lint` | 245 problems: 239 errors, 6 warnings. Includes React render/effect issues and widespread explicit `any`. |
| Backend `npm test -- --runInBand` | Fails compiling Jest globals (`describe`, `beforeEach`, `it`, `expect`); zero tests execute. |
| Payment service negative-amount probe | Confirmed using compiled service and fake DB: existing paid=100, payment=-50 gives paid=50 and due=450 on a total=500 invoice. No real DB used. |

## Launch blockers

### 1. Login page bypasses the implemented brute-force protection — high

`frontend/src/pages/auth/Login.tsx:18` calls `/auth/unified-login`. `backend/src/modules/auth/auth.service.ts:707` implements this separately from `login()` and does not check Redis blocks, increment failed attempts, or reset counters. It also tries every active tenant database when no slug is supplied. No global throttler is registered in `app.module.ts`.

Impact: repeated password guesses against both platform and tenant accounts, with database work growing with tenant count. Apply shared rate limiting to every login path; require tenant context or use a controlled account directory instead of scanning all tenants.

### 2. Sensitive tenant APIs lack role and record authorization — high

Settings, branches, form fields, and finance writes require only `JwtGuard`; they have no role guard. Leads listing/detail/delete do not receive the caller's identity for ownership enforcement. The optional `manager_id` query filter is supplied by the client, not enforced from the authenticated user.

Evidence: `modules/settings/settings.controller.ts`, `modules/branches/branches.controller.ts`, `modules/form-fields/form-fields.controller.ts`, `modules/finance/finance.controller.ts`, `modules/leads/leads.controller.ts`, and `leads.service.ts:253,416,506`.

Impact: a normal authenticated tenant user can call APIs directly to change company configuration, manipulate finance, or access/delete other users' leads within that tenant. Define the intended role matrix and enforce it on the backend, including assigned-user/branch constraints. This finding does not demonstrate cross-tenant access.

### 3. Fresh tenant provisioning and migrations are incomplete — high

`database/db-manager.service.ts` provisions only `001_tenant_schema.sql`. Later files 002–009 supply branches, lead expansion, remarks and other structures used by current code. The migration runner also reads only 001. Additionally, `scripts/migrate-tenants.ts` filters `companies WHERE status != 'deleted'`, but the supplied master schema has no `status` column.

Impact: existing developer databases may work while a fresh deployment or newly onboarded company fails. Use one ordered, versioned migration runner for both existing and newly created tenants; verify against completely empty master and tenant databases. Fail the command if any tenant migration fails instead of printing overall success.

### 4. Password recovery has no attempt limit and weak boundary validation — high

`auth.service.ts:447` and `superAdminResetPassword()` compare OTPs without counting failed verification attempts. Resend cooldown does not limit guesses. OTP generation uses `Math.random()`. Reset endpoints accept individual body properties rather than the available validated DTO, and the service checks equality without a minimum password policy.

Impact: online OTP guessing and weak replacement passwords. Use cryptographic OTP generation, attempt limits per account/IP, atomic consume-on-success, validated password policy, and generic recovery responses. Apply to tenant and super-admin recovery.

### 5. Missing production secrets silently use public fallback values — high

`config/env.config.ts` supplies fixed JWT access/refresh secrets and default administrator credentials. `ConfigModule.forRoot` has no startup validation requiring production settings. This review did not print or assess private `.env` values.

Impact: an incorrectly configured production instance could accept forged tokens. Refuse startup when required production secrets are missing or equal defaults; require explicit initial administrator credentials. Do not infer safety merely from an existing local `.env`.

### 6. Invoice payment integrity is unsafe — high

`finance.service.ts:884` converts the incoming amount with `Number()` and updates a total read earlier, without positive/finite amount validation, row locking, idempotency, or a payment ledger insert.

Confirmed: a negative payment reduces the paid amount. Concurrent payments can overwrite one another because both read the same original balance. Use a validated DTO and transactional payment ledger with row locking/atomic updates, idempotency and an explicit overpayment policy.

### 7. Account/company suspension is not consistently enforced — high

`common/guards/jwt.guard.ts` trusts role and tenant claims until token expiry without checking active user/company state or session version. Tenant `refreshToken()` checks user activity but not whether its company remains active. Role changes, password resets and deactivation also leave already issued access tokens usable until expiry.

Impact: a suspended company can keep refreshing an existing active user's session. Check tenant eligibility during refresh and enforce a defined revocation policy in protected requests, using short-lived cached status/session versions where appropriate.

## Other required work

### 8. WhatsApp functionality is local storage, not demonstrated delivery

`wadaddy.service.ts` creates campaign records and inserts chat messages into PostgreSQL. `sendMessage()` contains no provider API call; campaign creation does not dispatch messages. Do not advertise these paths as working WhatsApp delivery or real-time integration until a provider, inbound webhook verification, delivery updates and retries are implemented and tested.

### 9. Email jobs are lost on process restart

`digimail.service.ts` starts an unawaited async loop inside the web process. A restart/deployment can interrupt a campaign, leaving partial delivery and a processing record. The 500-recipient restriction is per request, not a daily quota. Add a persistent job queue/outbox with retries, idempotency and recovery. README mentions BullMQ, but this implementation does not use it.

### 10. Unsafe HTML preview shares the authenticated application origin

`frontend/src/pages/digimail/DigiMail.tsx:373,753` renders user-authored HTML via `dangerouslySetInnerHTML` with no sanitization. Event-handler HTML can execute in that page. Auth tokens persist in localStorage (`src/store/auth.store.ts`), increasing the impact of application-origin script execution. Use a sandboxed preview iframe or a vetted sanitization policy. Browser exploit execution was not performed.

### 11. Runtime DDL and public tenant scans will hurt reliability

`finance.service.ts` runs many CREATE/ALTER statements through `ensureTables()` during normal requests. Public invoice/quotation routes iterate active tenant databases; tracking pixels similarly scan tenant DBs. Move DDL into migrations and resolve public tokens through a master lookup or signed tenant locator. Set pool budgets/eviction as tenant count grows; current tenant pools allow 10 connections per tenant without a cache bound.

### 12. Frontend session edge case and oversized initial load

`src/lib/api.ts` sets `isRefreshing=true` before checking for a refresh token. Its no-refresh-token return occurs before `finally`, leaving the flag true and later 401 requests waiting in the queue. Reset state and drain the queue in every exit path. The router eagerly imports all pages; introduce route-level lazy loading to reduce the approximately 2 MB initial JS bundle. Client routes also lack role-specific guards and do not enforce mandatory first password change; backend enforcement is essential.

### 13. IP restrictions are not wired in

`common/guards/ip.guard.ts` is not applied to the reviewed routes. It also trusts raw `x-forwarded-for` and allows access on DB errors. If IP restrictions are a supported feature, wire them into the intended paths and define trusted proxy handling and fail-closed behavior.

### 14. Automated coverage and deployment documentation are insufficient

The only unit test is the scaffold Hello World controller test, and it currently does not compile. The supplied e2e test is also a scaffold route test; no meaningful auth, role isolation, provisioning, payment concurrency or lead lifecycle tests were found. No frontend test script exists.

README instructs copying `.env.example` files that are absent, and running `pnpm run migrate` although only `migrate:master` and `migrate:tenants` exist. SQL assets are read from `src/sql` at runtime, but `nest-cli.json` does not copy them into dist; a dist-only deployment will not provision tenants. Supply a tested deployment artifact, SPA route rewrites, environment templates and startup/migration instructions.

## What is positive

Both production builds compile. The backend has clear NestJS modules, password hashing with bcrypt, parameterized SQL in reviewed business queries, Helmet, an explicit CORS origin and a global validation pipe. Per-tenant databases are a useful isolation foundation. These mechanisms do not cover routes using `any`/inline interfaces, missing authorization, or incomplete provisioning.

## Release gate

1. Fix blockers 1–7 and the unsafe preview; add focused regression tests.
2. Provision from empty databases and run login, forced password change, user roles, lead CRUD/import/assignment/follow-up, quotation acceptance and invoice/payment scenarios.
3. Run two-tenant negative access tests, suspended-company refresh tests, OTP abuse tests and concurrent payment tests.
4. Repair test/lint gates, implement durable mail delivery, and either complete WhatsApp delivery or clearly disable unfinished features.
5. Deploy to staging with explicit production URLs/secrets and the complete migration assets. Verify browser flows, mobile layout, deep links, SMTP, PDF generation and integrations.
6. Verify HTTPS/proxy configuration, PostgreSQL/Redis access and TLS requirements, health/readiness checks, logs/alerts, backup restore and rollback on the actual hosting environment.

Actual database contents, dependency vulnerability status, browser UI behavior, provider delivery, production infrastructure, backup restoration and load capacity remain unverified. Successful builds alone do not establish those properties.
