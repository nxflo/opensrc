# MCP Server Integration

## Overview

The NXFLO MCP server (`src/apps/mcp/index.ts`) exposes the marketing tool registry, brand memory resources, and workflow prompts over the Model Context Protocol, using the stdio transport. Any MCP-compatible client can connect.

It publishes every tool in the registry except two groups (see `src/apps/mcp/skipTools.ts`): the five orchestration tools that only work inside the agent runner (`agent`, `skill`, `team`, `consult_oracle`, `request_clarification`), and the three superuser-only cloud tools (`cloud_run_list_revisions`, `cloud_run_set_traffic`, `cloud_sql_query`), which the chat runner allows only for an elevated superuser. That is 136 of the 144 registered tools.

## Authentication

The server requires a valid workspace token. It will not start without one.

```bash
NXFLO_TOKEN=<64-char-hex-token> bun run src/apps/mcp/index.ts
```

A workspace token is the `token` field of a workspace record. `POST /api/admin/workspaces` returns it when it creates a workspace. In filesystem mode it is also the file name under `$NXFLO_HOME/workspaces/`; with Postgres it is stored in `nxflo_workspaces`.

All tool calls and resource access run as the authenticated workspace's client.

## Client Configuration

### Claude Code

```json
// ~/.claude/settings.json or project .mcp.json
{
  "mcpServers": {
    "nxflo": {
      "command": "bun",
      "args": ["run", "/path/to/nxflo/src/apps/mcp/index.ts"],
      "env": {
        "NXFLO_TOKEN": "<workspace-token>"
      }
    }
  }
}
```

### Claude Desktop

```json
// ~/Library/Application Support/Claude/claude_desktop_config.json
{
  "mcpServers": {
    "nxflo": {
      "command": "bun",
      "args": ["run", "/path/to/nxflo/src/apps/mcp/index.ts"],
      "env": {
        "NXFLO_TOKEN": "<workspace-token>"
      }
    }
  }
}
```

### Cursor / Other MCP Clients

Same pattern — set `command`, `args`, and `NXFLO_TOKEN` in env per the client's MCP config format.

## Available Tools (136)

Tool names by family. The registry is `registerTools()` in `src/core/tools/index.ts`; Google Ads report tools come from `src/core/tools/googleAdsReports.ts`.

| Family | Tools |
| --- | --- |
| Brand memory | `get_brand_voice`, `save_brand_voice`, `get_personas`, `save_persona`, `save_offer`, `save_competitor` |
| Content generation | `generate_email_sequence`, `google_ads_copy`, `sms_campaign`, `generate_content_calendar`, `analyze_copy`, `build_campaign_brief` |
| Campaign library and performance | `save_campaign`, `list_campaigns`, `save_ad_performance`, `get_ad_performance` |
| CRM (needs Postgres) | `crm_pipeline`, `crm_list_deals`, `crm_list_contacts`, `crm_create_contact`, `crm_create_deal`, `crm_update_deal`, `crm_create_activity` |
| Meta Ads | `meta_ads_status`, `meta_list_ad_accounts`, `meta_list_campaigns`, `meta_campaign_insights`, `meta_account_insights`, `meta_adset_insights`, `meta_list_audiences`, `meta_ads_create_campaign`, `meta_ads_update_campaign`, `meta_ads_pause_campaign` |
| Google Ads (read-only) | `google_ads_status`, `google_ads_list_accounts`, `google_ads_list_campaigns`, `google_ads_campaign_insights`, `google_ads_account_insights`, `google_ads_keyword_insights`, `google_ads_gaql_query`, `google_ads_search_terms_report`, `google_ads_impression_share`, `google_ads_bidding_status`, `google_ads_budget_pacing`, `google_ads_conversion_actions`, `google_ads_change_history` |
| TikTok Ads | `tiktok_ads_status`, `tiktok_list_ad_accounts`, `tiktok_list_campaigns`, `tiktok_campaign_insights` |
| Pinterest Ads | `pinterest_ads_status`, `pinterest_list_ad_accounts`, `pinterest_list_campaigns`, `pinterest_account_insights` |
| LinkedIn Ads | `linkedin_ads_status`, `linkedin_list_ad_accounts`, `linkedin_list_campaigns`, `linkedin_account_insights` |
| Snapchat Ads | `snapchat_ads_status`, `snapchat_list_organizations`, `snapchat_list_ad_accounts`, `snapchat_list_campaigns`, `snapchat_campaign_insights` |
| Google AdSense | `adsense_list_accounts`, `adsense_earnings_summary`, `adsense_report` |
| Google Search Console | `gsc_list_sites`, `gsc_inspect_url`, `gsc_index_coverage`, `gsc_list_sitemaps`, `gsc_search_analytics` |
| Google Analytics (GA4 Data API) | `google_analytics_status`, `google_analytics_list_properties`, `google_analytics_run_report`, `google_analytics_traffic_summary` |
| GA4 Measurement Protocol | `ga4_configure`, `ga4_status`, `ga4_send_event`, `ga4_test`, `ga4_disconnect` |
| Meta Conversions API | `capi_configure`, `capi_status`, `capi_send_event`, `capi_test`, `capi_disconnect` |
| Google Tag Manager | `gtm_list_tags`, `gtm_list_triggers`, `gtm_list_variables`, `gtm_create_tag`, `gtm_create_trigger`, `gtm_create_variable`, `gtm_create_ga4_tag`, `gtm_create_meta_pixel_tag`, `gtm_create_google_ads_conversion_tag`, `gtm_delete_tag`, `gtm_publish` |
| Google Workspace | `google_apps_access_matrix`, `google_calendar_connection_status`, `google_calendar_list_events`, `google_calendar_create_event`, `google_calendar_freebusy`, `google_calendar_disconnect`, `google_calendar_audit_log`, `google_cloud_schedule_sync`, `google_gmail_list_messages`, `google_gmail_send_message`, `google_drive_list_files`, `google_drive_create_file`, `google_sheets_read_values`, `google_sheets_write_values` |
| WordPress | `wordpress_status`, `wordpress_connect`, `wordpress_disconnect`, `wordpress_list_pages`, `wordpress_get_page`, `wordpress_update_page`, `wordpress_audit_schema`, `wordpress_purge_cache` |
| Webhooks | `webhook_create`, `webhook_list`, `webhook_send`, `webhook_fire`, `webhook_delete` |
| ADCP | `adcp_status`, `adcp_list_sellers`, `adcp_get_products`, `adcp_build_media_plan` |
| Voice (ElevenLabs) | `narrate`, `list_voices`, `voice_usage` |
| Tracking and DNS | `deploy_tracking`, `dns_setup_plan`, `dns_connect_links` (alias `dns_terraform_snippet`) |
| Research and knowledge | `web_search`, `retrieve_knowledge`, `ground_claim` |

## Resources

| URI | Description |
| --- | --- |
| `nxflo://memory` | Full brand memory for the workspace |
| `nxflo://memory/{file}` | Individual memory file |

## Prompts

| Name | Description | Parameters |
| --- | --- | --- |
| `campaign` | Full campaign pipeline | `product`, `goal`, `channels?` |
| `audit` | Ad performance audit | `period?` |
| `onboard` | Brand onboarding wizard | `business` |
| `seo-index` | Google Search Console indexing | `domain`, `project?` |

## Security

- The token is validated at startup; inactive workspaces, and workspaces whose client no longer exists, are rejected (`validateToken()` in `src/core/auth/workspaces.ts`).
- Every tool call and resource read is scoped to the authenticated workspace's client.
- Memory file access is protected against path traversal (`src/apps/mcp/memoryPath.ts`).
- MCP tool calls go straight to the tool registry. They do not pass through the chat approval queue (`src/apps/daemon/toolApprovals.ts`) or the role checks the chat runner applies. Treat a workspace token as full access to every published tool, including write tools, and give it only to trusted operators.
