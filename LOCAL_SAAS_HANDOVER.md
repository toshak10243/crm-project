# Local CRM SaaS handover

Updated 7 December 2026. Work is local only. The supplied Hostinger invoice is a layout reference; its domain was not connected to this CRM.

## Clean reset and configurable roles (7 December)

The user-authorized local reset backed up the master and both old company databases, then replaced them with one fresh company, **CRM Workspace** (`crm-workspace`, database `crm_client_workspace`). Both old tenant databases were removed. Leads, documents, payments, sources, statuses, branches, templates, campaigns, custom roles and notifications were verified empty. Only four bootstrap accounts remain: Admin, Extra Admin, Manager and Sales. Sales reports to the new manager. Platform master access is preserved separately. Uploaded workspace files were moved into the reset backup.

Fresh login details are in `.local-credentials/current.json` (gitignored); old tenant logins no longer work. Every bootstrap account must change its random temporary password at first login. Their `.test` emails are local placeholders; replace them with real recipient addresses before using email delivery. Complete company billing details before issuing invoices.

**Users ? Administrators** contains Admin and Extra Admin. **Users ? Team members** contains Manager, Sales and future custom-role members. **Master ? Roles & permissions** creates custom roles with own-record or direct-team scope and explicit action permissions. Admin (including Extra Admin), Manager and Sales are fixed permission defaults. Legacy counselor/telecaller/accountant/agent options were removed from account creation. Settings, integrations, team administration and role administration remain admin-only. Backend permissions reload on every request; the UI syncs permissions periodically. Default role edits/deletion and deletion of in-use custom roles are blocked. The last active administrator cannot be removed.

Account creation and credential email jobs commit together. Temporary passwords are encrypted in the durable outbox, sent through workspace SMTP, and erased from the job after SMTP acceptance. Superseded jobs are cancelled; changed recipient/password credentials are not sent. UI reports queue status instead of claiming email delivery. User updates and password resets also produce notifications. Lead, quotation, invoice, payment, role, source and status changes create internal notification/email jobs; no-op login timestamps and document views do not spam the inbox. Recipients must have the relevant record-view permission. Ambiguous deliveries require review rather than automatic duplicate sends.

Reset backups: `.backups/clean-reset-2026-12-07T06-53-25-702Z`. They retain the old data for recovery and are not accessible through the CRM or tracked by Git. The reset helper requires an explicit `--execute`, checks localhost and expected database names, and refuses an existing target database; it is not an application startup seed.

## Admin, manager and sales workflow (7 December update)

- Administrators retain full workspace access and may assign directly to managers or sales representatives. In **Team members**, select a sales role and its **Reports to manager**. Existing reporting relationships were not guessed or changed.
- A manager sees their own leads plus leads assigned to their direct sales reports. Lists, dashboard metrics, details and reports all use this scope. Managers may transfer their records to themselves or their own sales team. Bulk transfers lock and validate all selected leads in a transaction; an out-of-team record rejects the entire action. Follow-up task ownership moves with the lead.
- Quotations and invoices are available to all operational roles under the same scope. Lead-linked documents follow the lead's assignee unless explicitly reassigned. Unlinked documents belong to their creator by default. Only admins/managers may reassign documents; only admins delete documents. Finance summary metrics use the same scope as the document list.
- Sales cannot open work reports. Managers see their own team's report; admin sees all. Settings, integrations and account/team administration remain admin-only.
- **Integrations** is now a separate admin page. Other users have **My profile**, containing name, phone, profile photo and a change-password link. Profile updates cannot change roles, reporting lines or company settings.
- IVR and WA Daddy modules, pages, routes, navigation and fake call-connected popups were removed. A normal phone dialer remains on leads. Historical database tables were retained to avoid deleting customer history. Meta/AiSensy provider integration remains as requested, including signed Meta callbacks.
- The header notification bell shows each user's own inbox, unread count and read controls. Transactional lead insert/update events notify active admins, the assignee and their manager; reassignment also notifies the previous assignee/manager. No-op timestamp updates do not produce notifications. Cron runs every 30 seconds, queues each daily follow-up reminder once using India calendar dates and delivers internal email through workspace SMTP. SMTP-disabled workspaces keep email pending; in-app notifications still work. Ambiguous interrupted email deliveries require review instead of blind retries. No customer marketing email is automatically generated by a lead edit.
- Tests passed for manager/sales hierarchy, outsiders, direct assignment, atomic bulk reassignment, document/detail/summary scoping, retired APIs returning 404, profile field restrictions, inbox ownership, actual stage-change notification fan-out and duplicate-free fake SMTP/reminder workers. Real SMTP delivery and full mobile/visual acceptance remain unverified.

## Run locally

The app is running at http://localhost:5173 with API http://localhost:3001/api. PostgreSQL and Redis must remain running.

From this directory:

```powershell
npm run dev
```

This builds and runs the API directly, with frontend hot reload. Restart this command after backend edits. This avoids the Nest watch-mode `taskkill` restart failure observed on this Windows machine.

For a fresh checkout, install dependencies separately in `backend` and `frontend`, copy the `.env.example` files, configure PostgreSQL/Redis/JWT secrets, then run `npm run setup:local` and `npm run migrate:local`. The local migration command backs up the master and registered tenant databases before additive migrations. It refuses non-local database hosts. Backups are in `.backups`; they contain private data and must not be published.

The later clean reset replaced tenant accounts with four local bootstrap accounts; use the private credentials file described above.

Login follow-up: the existing `sharma-traders` local workspace had an expired plan. Its prior subscription fields were saved under `.backups/local-trial-before-*.json` and it was restored to a 30-day local trial. Login now checks the same subscription constraints as protected requests. The session interceptor ignores anonymous and stale-account failures, shares concurrent token refreshes, preserves sessions during provider/server outages, and suppresses expiry dialogs on login. Seven auth-client regression scenarios and actual CRM/platform login plus authenticated access passed. Run `node scripts/check-auth-client.cjs` for the client regression check.

## Implemented behavior

- Platform master retains company and platform administration. Tenant owners (`admin`, `extra_admin`) have workspace administration; Manager and Sales have permission-based finance access; other users share the dashboard layout with server-enforced assigned-lead restrictions. Role changes, disabled accounts and password resets invalidate existing sessions.
- Safer authentication: login rate limits, rotating single-use refresh tokens, password-change enforcement, cryptographic OTPs with attempt limits, and tenant/company/session validation.
- Versioned tenant provisioning and repeatable migrations exclude destructive historical screenshot seeds. Existing local data was backed up and migrated. Fresh workspaces receive an empty Main Branch rather than fake customers/campaigns.
- Quotation/invoice presentation shares an A4 printable layout, company logo and address, GSTIN, HSN/SAC, customer details, CGST/SGST or IGST, discount, payment/balance, terms and bank details. Issued documents retain a seller snapshot. Number allocation and payments are safe under concurrent requests; payment retries require an idempotency key.
- Mail has workspace SMTP configuration, starter templates, sender identity, sandboxed HTML preview, durable sending jobs and delivery ambiguity handling. Credentials are encrypted; no shared hardcoded Gmail account is used.
- Settings contain separate SMTP, Meta WhatsApp, Meta Lead Ads and AiSensy connections. AiSensy follows the existing Solar project's provider contract. Meta callbacks verify raw-body signatures; duplicate incoming messages/events are ignored. Lead Ads imports use a background queue. Approved WhatsApp templates can be submitted from Integrations through Meta or AiSensy. The former WA Daddy campaign UI was removed.
- Responsive CRM navigation preserves the existing blue/white visual direction. Routes load on demand. Initial application JavaScript is approximately 380 kB uncompressed instead of the original 2 MB single bundle; this is a bundle-size measurement, not a production latency guarantee.
- Readiness/liveness endpoints and reusable database/API verification scripts are included.

## Verification

| Check | Result |
| --- | --- |
| Backend and frontend production builds | Pass |
| Backend lint | Pass |
| Backend unit tests | 40 passed across 4 suites |
| Health endpoint e2e tests | 4 passed |
| Isolated real PostgreSQL checks | Pass: repeated migrations preserve data, assignment/task ownership, concurrent numbering/payments, GST totals, quote conversion, encrypted secrets, concurrent mail and Meta event workers |
| Actual HTTP API smoke checks | Pass: unified login, platform dashboards, scoped reports/leads, cross-tenant and role denials, public documents, suspended companies, refresh-token replay rejection, signed/deduplicated WhatsApp callbacks |
| Local running services | UI HTTP 200; API readiness HTTP 200 with PostgreSQL and Redis |
| Frontend lint | Still fails: 199 explicit `any` typing violations; no remaining hook warnings in the final lint report. Rules were not disabled. |
| Visual verification | Desktop login inspected. Full logged-in desktop/mobile and printed-page visual acceptance remains unverified. |

Tests use disposable databases, fake recipients/providers and synthetic accounts. No real email or WhatsApp message was sent. Temporary test databases were removed.

## Configuration and limits before client launch

1. Enter the actual business details, GSTIN, logo and bank information in Settings. Supply workspace SMTP, Meta or AiSensy credentials; saved settings alone do not prove provider delivery. Platform password-recovery/onboarding emails use the server SMTP environment configuration.
2. Meta requires an externally reachable HTTPS callback, page/WhatsApp permissions and provider approval. Local callback URLs cannot receive public Meta events without a tunnel. Approved/live campaigns and recipient opt-in are required for AiSensy sending. References: [AiSensy API](https://wiki.aisensy.com/en/articles/11501889-api-reference-docs), [Meta Lead Ads](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen).
3. Complete real-provider delivery tests, logged-in mobile/desktop review, invoice print review and the remaining frontend typing cleanup before calling this fully launch-ready. No claim of zero client issues is made.
4. GST fields and arithmetic do not implement government e-invoice IRN generation, e-way bills, or certify tax compliance. The issuer must supply correct GST treatment and business information.
5. IVR and WA Daddy were removed in the 7 December update. Their historical SQL tables are retained only for data preservation.
6. Keep `INTEGRATION_ENCRYPTION_KEY` stable and backed up with database recovery material. Changing it makes existing encrypted integration credentials unreadable. Configure HTTPS, allowed origins, proxy trust and independent backups when you deploy.

The original audit is in `PRODUCTION_READINESS_REVIEW.md`; it records the state before these fixes, not the current verification results.


## 7 December: two-company readiness verification

- HTTP tests now sign into two temporary companies with identical user IDs and emails. Both directions deny foreign lead writes and document reads. Spoofing `x-tenant-slug` cannot change the authenticated database. Company profiles/logo data, public document seller snapshots, integration settings and notification inboxes remain separate.
- Multi-company tenant login requires a workspace code rather than choosing the first matching company. Single-company login remains compatible. Use `/login?workspace=crm-workspace` locally; invitation emails include the corresponding workspace code automatically.
- Browser refresh coordination compares both user ID and company slug, so a session switched to another company cannot resume an old company's pending request.
- Tenant and platform refresh rotations now delete and replace refresh tokens in one transaction. Simulated replacement-insert failures return HTTP 503, preserve the original token and allow retry. Invalid/replayed tokens still return HTTP 401.
- Verified: backend/frontend builds, 40 unit tests, 4 health e2e tests, 10 browser-auth regression scenarios, database integration tests and expanded actual HTTP isolation tests. External delivery tests use fake providers only.
- Local review does not verify live DNS/TLS, host firewall/proxy configuration, backup restore on the deployment host, real SMTP/Meta/AiSensy delivery, or production load. These require the final hosting environment and provider accounts. Existing whole-project frontend typing lint debt and full logged-in mobile/print visual acceptance are still tracked above.
