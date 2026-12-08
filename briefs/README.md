# Google Ads briefs

A brief is a JSON file that describes one or more Search campaigns: budget, bidding, ad groups, keywords, responsive search ads and negatives. `scripts/apply-ads-brief.ts` reads a brief and creates everything in it through the Google Ads API.

[`example-brief.json`](example-brief.json) is a starting point. Before you use it:

- Set `customer_id` to your Google Ads customer id, and `client` to the nxflo workspace that holds the Google Ads connection.
- Replace `geo_target_ids`. `2840` is the whole United States. A campaign with no location target serves nationally, so list the ids for the area you serve. Google publishes them as [geo target constants](https://developers.google.com/google-ads/api/data/geotargets).
- Leave `status` as `PAUSED`. Every campaign, ad group and ad is created paused, and a campaign stays paused until you enable it in Google Ads. A campaign whose brief says `ENABLED` is switched on as the last step of the apply and starts spending.

Check a brief against the API without creating anything:

```bash
bun run scripts/apply-ads-brief.ts briefs/example-brief.json \
  --client=acme-plumbing --customer-id=123-456-7890 --dry-run
```

Run it again without `--dry-run` to create the campaigns. The field reference is the `AdsBrief` type in [`src/core/integrations/googleAdsOrchestrator.ts`](../src/core/integrations/googleAdsOrchestrator.ts).
