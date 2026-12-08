# First-Party Landing-Page Tracker

nxflo serves a workspace-scoped first-party tracker for landing pages. It feeds the CRM analytics on the Data screen. It stores its rows in Postgres, so it needs a Postgres-backed deployment.

## Embed

```html
<script
  src="https://<your PUBLIC_URL host>/nxflo-tracker.js"
  data-client="<workspace client slug>"
  data-source-prefix="<source id prefix>"
  defer></script>
```

- The tracker posts to the origin it was loaded from (`src/apps/web/nxflo-tracker.js`).
- `data-client` is the workspace client slug. If it is missing, the script falls back to `window.NXFLO_CLIENT`, then to `nxflo`.
- `data-source-prefix` defaults to `<client>_site`. It prefixes the source id of leads captured from that site.

## Endpoints

- `POST /api/events/pageview` records pageviews into `nxflo_landing_page_views` (`src/apps/daemon/routes/demo.ts`, `src/core/storage/postgres/landingPages.ts`). Pageviews are recorded only when the page's host is the `PUBLIC_URL` host or is listed in `NXFLO_PAGEVIEW_ALLOWED_HOSTS` (comma-separated); other origins get `{ "ok": true, "skipped": "origin_not_allowed" }`. The endpoint allows 120 requests per minute per IP. When the workspace has Meta CAPI configured, a `PageView` event is also sent, unless `NXFLO_CAPI_PAGEVIEW_ENABLED=0`.
- `POST /api/forms/lead` records a website lead, mirrors it into the CRM, sends the in-app lead notification, posts to a Zapier catch hook when `NXFLO_ZAPIER_LEAD_WEBHOOK_URL` is set (scoped by `NXFLO_ZAPIER_LEAD_WORKSPACE`), and fires Meta CAPI when configured.
- `GET /api/data/landing-pages/metrics` joins pageviews, CRM leads, pipeline value, and CAPI delivery by landing page for the Data screen.

## Verify a lead

Check that a known website submission reached the workspace CRM:

```bash
NXFLO_WORKSPACE_CLIENT=<client> bun run ops:verify:lead-crm -- --submission-id <submission_id>
```

The verifier is workspace-scoped: it refuses to run without a client (from `--client` or `NXFLO_WORKSPACE_CLIENT`), and every lookup is filtered by that client. It also accepts `--source-id`, `--source-id-prefix` and `--lead-id`.
