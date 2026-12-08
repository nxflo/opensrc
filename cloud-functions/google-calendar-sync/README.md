# nxflo Google Calendar Sync Function

This is the HTTP Cloud Function target used by `google_cloud_schedule_sync`.

## Deploy

```bash
gcloud functions deploy nxflo-google-calendar-sync \
  --gen2 \
  --project=<your-gcp-project> \
  --region=<region> \
  --runtime=nodejs20 \
  --source=cloud-functions/google-calendar-sync \
  --entry-point=nxfloCalendarSync \
  --trigger-http \
  --allow-unauthenticated \
  --set-env-vars=NXFLO_SYNC_TOKEN=<token>
```
