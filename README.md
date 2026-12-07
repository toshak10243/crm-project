# CRM workspace

React/TypeScript frontend and NestJS/PostgreSQL backend. Each company uses an isolated tenant database; the master database holds the company registry and platform administration.

## Structure

- `frontend/src/pages/`: active screens, grouped by feature.
- `frontend/src/components/`: shared UI, layout and finance document templates.
- `frontend/src/lib/`, `store/`, `router/`: API client, session state, permissions and routes.
- `backend/src/modules/`: feature APIs and business logic.
- `backend/src/common/`: authentication guards, access policies and shared services.
- `backend/src/database/`: master/tenant pools and migration runner.
- `backend/src/sql/master/` and `tenant/`: versioned schemas/migrations. Use the migration runner; historical tenant 003-005 seed files are intentionally skipped.
- `scripts/`: supported setup, development, migration and verification commands.
- `docs/`: implementation and reference notes.

## Local commands

Requires Node 24.9+, PostgreSQL, Redis and installed frontend/backend dependencies. Configure each `.env` from its `.env.example`; never commit credentials.

```sh
npm run dev
npm run build
npm test
npm run test:integration
node scripts/check-auth-client.cjs
node scripts/check-business-documents.cjs
```

`npm run dev` builds the backend once, starts API on port 3001 and UI on port 5173. Restart after backend edits. For existing local databases, `npm run migrate:local` backs up all registered databases before applying additive migrations. Never run the destructive reset helper unless a workspace data reset is intended.

## Finance documents

Quotation and invoice forms save a Classic GST / Tally or Detailed proposal template. The same saved layout renders authenticated previews, client links and Print / Save PDF. Company/bank details come from workspace Settings and are snapshotted when issued. Invoice particulars support order, dispatch, delivery and payment references. Quotation conversion retains its selected template and quotation reference.

## Local-only files

`.env`, `.backups/`, `.local-credentials/`, `.tmp-review/`, build output and dependencies stay out of Git. The supplied `admn.digiinksolutions.com/` PHP reference is ignored because it contains server configuration; CRM runs on the React/Nest stack. Retired duplicate pages, old standalone seed scripts and root SQL snapshots were archived locally before removal. Active migrations remain under `backend/src/sql/`.

## Profile

My profile provides editable name, phone and photo with read-only account/workspace/team details. See [profile behavior and verification](docs/profile.md).
