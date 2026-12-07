# My profile

The profile API selects an explicit allowlist of the signed-in user's fields and resolves company identity from the authenticated workspace. Branch, department, reporting manager and creator names are joined only inside that tenant database. Password hashes and session metadata are not returned.

Editable: full name, phone number and profile photo (PNG/JPG/WebP, up to 1 MB). Save updates the header/avatar auth state and local profile query. Draft edits survive background refetches; Discard restores the last saved personal values. Account metadata is read-only. Email, username, role, team assignments, active status and account dates cannot be changed through this endpoint. Password changes use the existing password screen.

The page includes loading/retry states, disabled unchanged/pending saves, image preview/removal, success/error feedback, account status, workspace details and account timestamps. Empty optional fields are labeled instead of showing raw identifiers or undefined values. Custom role labels are resolved from the stored role definition.

Checks: production build; profile API assertions for metadata, no secret fields, protected edits, invalid phone/photo and duplicate phone; isolated desktop/mobile browser check for rendering, edit/discard, save persistence and horizontal overflow. The test changes only a disposable synthetic user's phone.

Browser verification: run the smoke API with `--keep`, run the test frontend on port 5174 pointing to port 3207, then `node scripts/check-profile-ui.cjs`. The smoke process supports a `.tmp-review/stop-<fixture database timestamp>` marker for graceful cleanup on environments that cannot forward Ctrl+C.
