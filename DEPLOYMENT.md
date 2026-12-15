# Deploying Ninjadex Ledger

Reviewed against repository configuration December 15, 2026. This guide does not
confirm which commit is deployed.

The app uses Supabase Auth for passwords and sessions. `public.people.id` is the
login username; `name` is the display name. `auth_user_id` uniquely links the Auth
user, and `admin` controls authorization. Identity and role fields are managed in
Supabase, not through client updates. Emails stay in `auth.users`.

Apply all schema migrations in order on a fresh database. For an existing database,
apply only unapplied migrations. The identity migration preserves an internal
before snapshot and renames legacy participant references; never replay it.

Deploy `supabase/functions/username-login/index.ts` as `username-login`.
The checked-in Supabase function configuration sets gateway JWT verification to **false** because this is the password login
endpoint; it authenticates the submitted credentials itself. It relies on the
built-in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` Edge
Function environment variables. The service key stays within Supabase.
`resolve_login` must remain service-role-only. No public email lookup is provided.

DigitalOcean environment variables:

| Variable | Scope | Encrypt |
| --- | --- | --- |
| NEXT_PUBLIC_SUPABASE_URL | Build and runtime | No |
| NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY | Build and runtime | No |
| APP_ORIGIN | Runtime | No |

Set `APP_ORIGIN` to `${APP_URL}` or the exact HTTPS origin without a trailing slash.
Remove the obsolete `AUTH_USERNAME_EMAILS` variable once this app version is
deployed. No additional DigitalOcean secret is needed for username login.

Use the Dockerfile, HTTP port 3000 and health path `/api/health`. Keep Supabase's
Auth Site URL aligned with the deployed origin. After deployment, verify login,
logout, financial data loading and partner access. Existing Auth passwords remain
unchanged. Participants without an Auth link cannot log in.

Login failures are generic. A database-backed limit permits ten attempts per
username per minute, in addition to Supabase Auth's own limits. Session tokens
are passed only to the caller and never logged or cached. The Next.js route uses
them to establish SSR cookies and checks the resulting identity before success.


## Release verification

The local workspace contains 20 migrations through
`20261215185716_booster_pack_currencies.sql`. All 20 names and versions match the configured project’s remote history as of December 15, 2026. The Loans page and data loader require
`20261119204642_shared_loans.sql` before deploying the updated app. It adds principal records and
partner-scoped read access; the loan RPC records full cash and derived partner
shares atomically. Grading-enabled app code requires
`20261109194900_grading_submissions.sql`; eBay reporting also requires `20261108194604_ebay_source_classification.sql`.
Check the target's migration history before applying anything. Existing deployed
projects must not replay historical data-import scripts.

The equal-per-card expense policy is an application calculation change in
`lib/model.ts` and `lib/sales.ts`; it needs no new schema migration. Deploy code
that understands `expenseAllocation` to display opted-in deals' P/L correctly.
Verify loan history/repayment forms, partner loan visibility, balance drilldowns, proceeds/P&L breakdowns, eBay views and grading after
deployment with appropriately scoped accounts. Do not use production financial
writes as smoke tests.

`.do/app.yaml` is a template: replace the repository and publishable-key
placeholders, and add `APP_ORIGIN` at runtime (it is not included in the template).
Use the actual HTTPS origin or App Platform's `${APP_URL}` binding. Do not infer
successful deployment from local Git status.

Private CSVs, import scripts, handoff documents and the local demo route are
excluded from Git. They are not required at runtime; the public checkout does
not contain the private demo or historical test fixtures. Keep these files out
of public commits. No commit or push is authorized merely by following this guide.


## Booster Pack Sales deployment (December 15, 2026)

The configured database has all 20 migrations. Local HEAD `a019307` tracks 17.
Check that the release includes the new page, proxy matcher, navigation and pack
code along with all three migrations absent from that commit.

- `20261206210112_dbz_supplier_adjustment.sql`
- `20261206210728_dbz_refund_applied_credit.sql`
- `20261215185716_booster_pack_currencies.sql`

Older clients assume all invoices are CAD and can mislabel USD balances.
Keep the existing RPCs and API path. No new environment variables are required.

Check that `/dbz` redirects to `/booster-packs`. Switch orders and verify
supplier currency, payments, stock, shipments and customer balances. CAD
orders show both CAD and USD payments. USD orders show fixed inventory costs
and a USD payable. Check that reversed receipts remain excluded from totals.
Confirm that pending grading submissions can show paid fees and that partner
statements distinguish noncash adjustments from expenses. Use read-only
checks in production. Existing orders must not be reimported.
