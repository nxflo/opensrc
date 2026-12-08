# Customer Onboarding Checklist

## 1. Workspace Setup

- [ ] Workspace created (admin panel, or `POST /api/admin/workspaces` with the admin token)
- [ ] Login credentials provisioned (email/password; Google login only if `NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN=1`)
- [ ] Client can log in at `<PUBLIC_URL>/login` (send a one-time `/login#invite=...` link)

## 2. Brand Memory

- [ ] **Brand voice** captured — tone, language, do's and don'ts, example phrases
- [ ] **Audience personas** defined (2-3 minimum) — demographics, pain points, goals, triggers
- [ ] **Core offers** saved — name, description, pricing, guarantee, urgency hooks
- [ ] **Competitors** identified (2-3) — positioning, strengths, weaknesses

Run the `onboard` skill to walk through all of this interactively:
```
> onboard my business
```

## 3. Ad Platform Integrations

Connect whichever platforms the client uses:

- [ ] **Meta Ads** — OAuth connect via `/api/integrations/meta/connect`
- [ ] **Google Ads** — OAuth connect via `/api/integrations/google-ads/connect`
- [ ] **TikTok Ads** — OAuth connect via `/api/integrations/tiktok/connect`
- [ ] **Pinterest Ads** — OAuth connect via `/api/integrations/pinterest/connect`
- [ ] **LinkedIn Ads** — OAuth connect via `/api/integrations/linkedin/connect`
- [ ] **Snapchat Ads** — OAuth connect via `/api/integrations/snapchat/connect`

Each connect flow needs the platform's app credentials in the server environment (see `.env.example`) and `NXFLO_OAUTH_STATE_SECRET`.

Verify connection status:
```
> check my ad platform connections
```

## 4. Google Workspace

One OAuth connect (`/api/integrations/google/apps/connect`, or `/api/integrations/google/calendar/connect` for Calendar only) covers:

- [ ] **Google Calendar** — scheduling
- [ ] **Gmail** — email sending
- [ ] **Google Drive** — file storage
- [ ] **Google Sheets** — data import/export

## 5. Webhooks (Optional)

- [ ] Inbound webhooks configured for external triggers
- [ ] Outbound webhooks configured for CRM/Slack notifications

## 6. First Campaign

- [ ] Run first campaign: `build a campaign for [product]`
- [ ] Review generated assets in the content library
- [ ] Verify brand voice compliance in output
- [ ] Confirm tracking pixel configurations

## 7. Ongoing

- [ ] Historical ad performance reports saved (`save_ad_performance`)
- [ ] Content calendar generated for first 2-4 weeks
- [ ] Team members added to workspace (if applicable)
