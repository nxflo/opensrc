# UI Design Spec

Status: reference. This is the design brief the web app was built from. It describes the target, not the current implementation; check `src/apps/web` for what exists.

Design a complete dark-mode AI marketing operations platform called "NXFLO". Production SaaS dashboard. Every screen, every state, every feature.

Brand system: Military/command-center aesthetic matching the existing landing page at nxflo.io. Background #050507. Surface #0a0a0f. Raised surface #111118. Borders rgba(255,255,255,0.06). Primary text #e8e8ed. Dimmed text rgba(255,255,255,0.35). Muted text rgba(255,255,255,0.15). Accent blue #4f6ef7. Status green #34d399 with 0 0 6px glow. Warning amber #f59e0b. Error red #ef4444. Fonts: Inter (body, 400-800), Space Grotesk (all labels, mono elements, navigation — always uppercase, 10-11px, letter-spacing 0.05-0.3em). Zero border-radius on everything — all sharp corners, no rounded anything. 8px base grid. No emojis, no illustrations, no decorative elements. Information density over whitespace. Material Symbols Outlined icons only (weight 300, no fill). Hover states use brightness-110 or bg-white/5. Selection color is accent blue. Text hierarchy through opacity (100%, 35%, 15%) not font size variation.

Component system:

Buttons: primary (accent blue fill, uppercase label 11px), secondary (1px white/10% border, transparent bg, uppercase label), ghost (no border, text only), destructive (red border, red text, transparent bg)
Inputs: #0a0a0f bg, 1px border, white/35% placeholder, white/80% value, accent blue left border on focus
Cards: #0a0a0f bg, 1px border, hover shifts to #111118. No shadows.
Tables: no alternating rows, 1px bottom border per row, hover row subtle highlight
Badges: small uppercase Space Grotesk labels with colored 6px diamond marker, not pills
Tabs: bottom border style, accent underline on active, white/30% inactive text
Modals: centered, #050507/70% overlay, sharp-cornered #0a0a0f card with 1px border
Toast notifications: bottom-right, 1px border, accent-colored left edge, auto-dismiss
Dropdowns: #0a0a0f bg, 1px border, hover #111118 per item
Progress indicators: thin 2px bars, accent blue fill on white/6% track
Skeleton loaders: #111118 blocks with subtle opacity pulse
Status indicators: small 6px circles with matching glow (green for operational, amber for warning, red for error, gray for inactive)
Section headers: uppercase Space Grotesk label at 10px with white/20% color, then large Inter bold heading below with tight negative letter-spacing (-0.03em)
Proof strips / data tickers: horizontal scrolling uppercase labels separated by diamond markers, matching the landing page pattern
PAGES
1. Login
Full dark #050507 background. Centered vertically and horizontally. NXFLO logo (the crystalline cube) + "NXFLO" wordmark in Space Grotesk 15px tracking 0.2em, centered above the form. Below: email input, password input, "SIGN IN" primary button full-width. 1px divider with "OR" label centered. Google OAuth button (secondary style with Google icon). "FORGOT PASSWORD" ghost link below in muted text. Error state: accent red left border on inputs, red error message text below field. No card wrapper — the form floats directly on the background with only the border on inputs providing structure.

2. Onboarding Wizard
5-step horizontal progress bar at top. Steps labeled in uppercase Space Grotesk: BRAND VOICE / PERSONAS / OFFERS / COMPETITORS / REVIEW. Active step has accent underline and white text. Completed steps have green diamond marker. Future steps are white/15%. Thin 2px connecting line between steps.

Step 1 — Brand Voice: Section label "VOICE PROFILE" in white/20%. Textarea for tone description, textarea for language guidelines, textarea for restrictions, textarea for example phrases. Each textarea labeled with uppercase 9px Space Grotesk.

Step 2 — Personas: Repeating card group on #0a0a0f. Each persona card: name input, age range, income bracket, pain points textarea, goals textarea, buying triggers, objections, preferred channels. Diamond bullet accent markers on each field label. "ADD PERSONA" secondary button at bottom.

Step 3 — Offers: Same card pattern. Name, description, price, original price, deliverables, guarantee, urgency hook, target persona dropdown.

Step 4 — Competitors: Name, website URL, positioning textarea, strengths list, weaknesses list.

Step 5 — Review: All entered data displayed as read-only sections matching the Brand Memory Panel layout. Each section collapsible. "LAUNCH WORKSPACE" primary button centered at bottom.

Navigation: "BACK" ghost button left, "NEXT" primary button right, step indicator centered.

3. Main Chat Interface
Full viewport height. Three-column layout.

Left sidebar (240px, collapsible to 48px icon strip):

Top: NXFLO logo (cube, 32px) + "NXFLO" wordmark. 1px border bottom.
"NEW SESSION" secondary button, full sidebar width.
Session list: each row is full-width, 1px bottom border. Shows first message preview truncated to one line in white/25% 12px, timestamp in white/10% 9px Space Grotesk uppercase, cost in accent 9px. Active session has accent blue left border 2px.
1px divider.
Navigation items: uppercase 10px Space Grotesk, white/30%, active item has white/100% + accent left border. Items: CHAT, LIBRARY, ANALYTICS, INTEGRATIONS, MEMORY, SETTINGS. Material icon left of each label (20px).
Bottom pinned: workspace name in white/15% 9px uppercase, settings gear icon.
Collapse button: chevron icon that reduces sidebar to 48px showing only icons.
Center — Chat thread (fluid width):

Top bar: thin strip showing session info — "SESSION" label + truncated first message as title, cost counter updating live, token count, elapsed time. 1px bottom border.
Messages scroll area with #050507 bg.
User messages: right-aligned, #111118 bg block with 1px border, white text 14px, timestamp below in white/10% 9px.
Agent messages: left-aligned, no background, white/45% text 14px, rendered markdown. Headers in white bold. Code blocks in #0a0a0f with 1px border and Space Grotesk font. Links in accent blue underlined.
Tool call cards embedded inline in agent messages: #0a0a0f card with 1px border. Left: material icon for tool category + tool name in uppercase 10px Space Grotesk. Right: status — spinning thin accent loader during execution, then green diamond + "COMPLETE" or red diamond + "FAILED". Below tool name: execution time in white/10%. Collapsible output area — click chevron to expand raw JSON/text result in Space Grotesk 12px.
Multi-agent pipeline visualization when campaign skill runs: horizontal pipeline rendered as connected cards. Five phases: RESEARCH / STRATEGY / PRODUCTION / REVIEW / DEPLOY. Each phase card: #0a0a0f bg, 1px border, agent type label in 9px uppercase, status indicator, turn count "3/5 TURNS". Connecting lines between cards are 1px white/6%. Active phase has accent blue left border with subtle glow. Completed phases have green status. PRODUCTION phase fans out to 3 parallel lanes vertically (FACEBOOK, EMAIL, GOOGLE ADS) then reconverges at REVIEW. Inactive future phases are white/10% text.
Skill trigger card: when user types a skill command, show confirmation card before execution. #0a0a0f bg, 1px border. Header: skill name uppercase. Body: detected parameters as key-value pairs in Space Grotesk. Footer: "EXECUTE" primary button + "EDIT" secondary button.
Typing indicator: three 4px accent dots pulsing opacity sequentially.
Bottom — Input bar:

Full width strip, #0a0a0f bg, 1px top border.
Input field: no visible border, transparent bg, white/35% placeholder "MESSAGE NXFLO...", white text on type.
Right: send button (accent blue square, arrow-up material icon). During generation: becomes "STOP" button (red square, stop material icon).
Left: slash command icon. Typing "/" triggers dropdown overlay listing skills: CAMPAIGN, AUDIT, AB TEST, ONBOARD, SEO INDEX — each with one-line description in white/25%.
Right context panel (400px, togglable with keyboard shortcut):

Tab bar: MEMORY / TOOLS / SESSION — same tab style as rest of app.
MEMORY tab: current brand memory rendered as readable sections with section headers.
TOOLS tab: searchable input at top, scrollable list of all tools. Each tool row: name in white 13px, description in white/25% 12px, read-only badge (green diamond) or read-write badge (amber diamond).
SESSION tab: session ID (monospace truncated), start time, message count, total cost, token usage split (input/output), model name.
4. Content Library
Toggle between grid and list view (two material icons top right).

Grid view: Cards in 3-column grid. Each card #0a0a0f bg, 1px border, hover to #111118. Card content: type label at top (uppercase 9px Space Grotesk, accent colored — "EMAIL SEQUENCE" / "AD COPY" / "SMS" / "CONTENT CALENDAR" / "CAMPAIGN BRIEF"). Campaign name in white 15px bold. Preview snippet in white/25% 12px, 2 lines max truncated. Bottom row: date in white/10% 9px, score badge if reviewed (number with colored diamond).

List view: Table. Columns: NAME, TYPE, DATE, SCORE, ACTIONS. Type column uses uppercase badges. Actions: view (eye icon), export (download icon), delete (trash icon, destructive).

Detail view (full page): Header with campaign name + type badge + date. If multi-channel, horizontal tabs below: FACEBOOK / INSTAGRAM / GOOGLE ADS / EMAIL / SMS / CONTENT CALENDAR. Each tab shows produced copy rendered as formatted text. Metadata inline: character count vs platform limit shown as "87/90" with green or red color, CTA highlighted with accent underline, brand voice score as a number with diamond marker. A/B variations shown as cards side by side. Action bar: "EXPORT" secondary button (dropdown: clipboard, markdown, CSV), "DELETE" destructive button, "RE-RUN" ghost button.

5. Email Sequence View
When generate_email_sequence runs: sequence type label at top (WELCOME / NURTURE / PROMOTIONAL / RE-ENGAGEMENT). Vertical timeline — thin 1px accent line running down left side. Each email card connects to the timeline with a horizontal line and numbered diamond marker. Card shows: send timing ("DAY 1" / "DAY 3" / "DAY 7") as label, subject line in white bold, preview text in white/35%, body content rendered as markdown, character counts. "SAVE SEQUENCE" primary button at bottom saves all to library.

6. Content Calendar View
Calendar grid — week columns, platform rows (INSTAGRAM / FACEBOOK). Header row shows dates. Each cell: #0a0a0f bg, 1px border. Cell content: post type label (REEL / CAROUSEL / STORY / STATIC) in uppercase 9px, caption preview truncated, hashtag count. Click cell to expand: full caption, hashtags listed, optimal posting time, content type recommendation. Empty cells show white/6% bg. "EXPORT" button (CSV, Google Sheets format).

7. Ad Copy Output View
Platform tabs: FACEBOOK & INSTAGRAM / GOOGLE SEARCH / DISPLAY.

Facebook & Instagram: 3 variations in a row. Each variation card: headline, primary text body, description, CTA button label (in accent). Character count badges per field.

Google Search: RSA format. Table of 15 headlines (30 char limit each) and 4 descriptions (90 char limit each). Each row shows text + character count bar. Display path preview below. Pin indicators for position preferences.

Display: Headline, long headline, description. Character limits shown.

8. SMS Campaign View
Vertical stack of message cards. Each card: SMS text rendered in Space Grotesk to suggest mobile display, character count "142/160" with color indicator, segment count badge. Opt-out language highlighted in white/15%. Urgency and scarcity hooks tagged with small uppercase markers. Multi-message sequences connected with timeline dots.

9. Analytics Dashboard
Metric cards row (4 across): Total Spend, Total Impressions, Avg CTR, Avg CPC. Each card: #0a0a0f bg, 1px border. Metric value large (32px Inter bold), label above (uppercase 9px Space Grotesk white/20%), trend indicator below — accent green up-arrow or red down-arrow + percentage change + "VS PRIOR PERIOD" label.

Performance chart area: Line chart on #0a0a0f bg with 1px border. Accent blue line for primary metric, white/15% grid lines, white/10% axis labels in Space Grotesk 9px. Toggle buttons above chart: SPEND / IMPRESSIONS / CLICKS / CTR. Date range picker top right (preset buttons: 7D / 14D / 30D / 90D + custom range). Platform filter dropdown.

Campaign performance table: Full width. Columns: CAMPAIGN, PLATFORM, SPEND, REACH, IMPRESSIONS, FREQUENCY, LINK CLICKS, CPC, CTR, CPM. Sortable columns (click header, arrow indicator). Values right-aligned. Click row to expand inline detail.

Platform breakdown: Horizontal stacked bar showing spend distribution across Meta / Google / TikTok / Pinterest / LinkedIn / Snapchat. Each segment colored differently (accent blue, green, amber, etc). Legend below.

Optimization recommendations: Cards in a list. Each card: title in white bold, impact level diamond marker (green HIGH, amber MEDIUM, white/25% LOW), description in white/25%, "APPLY" secondary button.

Keyword insights (Google Ads section): Table: KEYWORD, IMPRESSIONS, CLICKS, CTR, AVG CPC, CONVERSIONS, QUALITY SCORE. Quality score shown as number with color (green 7+, amber 5-6, red below 5).

10. Ad Performance Import
Full page. Drag-and-drop zone: dashed 1px border white/10%, "DROP CSV OR PASTE DATA" label centered in white/20% uppercase. Or file picker button. After upload: column mapping UI — two-column layout: left shows detected CSV columns, right shows NXFLO field dropdowns. Auto-mapped fields shown with green diamond. Unmapped fields show amber diamond. Preview table below showing first 5 rows of parsed data. "IMPORT" primary button + row count label.

11. Integrations Page
Section header: "INTEGRATIONS" label + "Connect your platforms" heading.

Ad Platforms grid (3 columns): Cards for Meta, Google Ads, TikTok, Pinterest, LinkedIn, Snapchat. Each card: #0a0a0f bg, 1px border. Platform name in white 15px bold. Platform logo below name (grayscale, subtle). Connection status: green 6px dot with glow + "CONNECTED" or gray dot + "NOT CONNECTED" in uppercase 9px. If connected: account name in white/25%, last sync timestamp. Button: "CONNECT" primary if disconnected, "MANAGE" secondary + "DISCONNECT" destructive ghost if connected.

Google Workspace grid: Same card pattern for Calendar, Gmail, Drive, Sheets. Calendar card additionally shows: next sync time, events synced count, sync trigger button.

Webhooks section: Section header "WEBHOOKS". Table: NAME, DIRECTION (INBOUND/OUTBOUND badge), TARGET URL (truncated monospace), CREATED, LAST FIRED, ACTIONS (test / delete). "CREATE WEBHOOK" secondary button opens modal: name input, description textarea, direction toggle (two buttons), target URL input, headers key-value pair editor (add/remove rows).

Tracking section: Section header "TRACKING DEPLOYMENT". Form: GTM Container ID input, GA4 Measurement ID input, Google Ads Conversion ID input, Google Ads Label input. Platform selector: horizontal button group (HTML / WORDPRESS / SHOPIFY / SQUARESPACE / WEBFLOW / WIX). Generated code snippet below in dark code block with Space Grotesk, "COPY" button top right of snippet.

12. Brand Memory Page
Full page, section-based layout.

Brand Voice section: "BRAND VOICE" header. Large editable textarea block with current voice description. Below: "TONE" label + editable text, "GUIDELINES" label + editable list, "RESTRICTIONS" label + editable list, "EXAMPLES" label + editable text. "SAVE" primary button appears only when changes detected (fixed bottom right of section).

Personas section: "AUDIENCE PERSONAS" header. Accordion cards, 1px border each. Collapsed: persona name in white 15px + one-line summary in white/25%. Chevron icon right side. Expanded: all fields editable inline — name, demographics, pain points, goals, triggers, objections, channels. "SAVE" button per card. "ADD PERSONA" secondary button at bottom.

Offers section: "OFFERS" header. Same accordion pattern. Collapsed: name + price. Expanded: all fields. "ADD OFFER" button.

Competitors section: "COMPETITORS" header. Same accordion pattern. Collapsed: name. Expanded: positioning, strengths, weaknesses. "ADD COMPETITOR" button.

Raw memory files (collapsible advanced section): "MEMORY FILES" header with toggle. File list: each row shows filename, type badge (BRAND/AUDIENCE/CAMPAIGN/REFERENCE), last updated timestamp. Click to open inline editor showing raw markdown with frontmatter visible. Save button per file.

13. Quality Review / Scoring View
When analyst agent scores assets: displayed inline in chat or as a detail view.

Score display: large number (0-100) with colored diamond marker (red below 50, amber 50-75, green above 75). Label "QUALITY SCORE" above.

Breakdown bars below: BRAND VOICE COMPLIANCE, CTA EFFECTIVENESS, CHARACTER LIMITS, CONVERSION POTENTIAL. Each as a horizontal bar — white/6% track, colored fill (same red/amber/green logic), score number right-aligned.

Flagged issues list: each issue is a row with red diamond marker, the specific guideline violated in white text, severity label (CRITICAL / WARNING), and suggested rewrite in white/25% below.

Side-by-side comparison (if rewrite suggested): two columns — "ORIGINAL" header left, "RECOMMENDED" header right. Changed text segments highlighted with accent blue underline.

14. A/B Test View
Two-column layout. "VARIANT A" header left, "VARIANT B" header right. Each column shows the full ad copy / email / content. Differences between variants highlighted with accent blue background at 10% opacity. Test hypothesis card above: bordered card with hypothesis text. Below the variants: recommended parameters card — test duration, minimum sample size, primary success metric, statistical significance threshold. Platform-specific setup instructions as collapsible section.

15. Tracking Pixel Deployment View
Tab bar: GTM / GA4 / GOOGLE ADS CONVERSION / GOOGLE ADS REMARKETING. Each tab: code snippet in #0a0a0f block with 1px border, Space Grotesk 13px, "COPY" button top right. Below snippet: platform-specific install instructions as numbered steps in white/35%. Verification checklist at bottom: items with empty checkbox squares, instructions for how to verify the pixel fires correctly.

16. Google Calendar View
Mini calendar grid: month view, small cells, today highlighted with accent border. Events shown as thin accent-colored bars in cells. Below calendar: upcoming events list, each row shows time range, event title, attendees count. "CREATE EVENT" section: inline form with title input, date picker (two text inputs for start/end with calendar dropdown), time picker, description textarea, attendees input (email chips — typed email becomes a bordered chip with X to remove), Google Meet toggle switch. "CREATE" primary button. Free/busy checker: time range inputs, visual block display — green blocks for free, red blocks for busy, gray for unknown. Audit log: collapsible table of all calendar actions — timestamp, action type, event name, status.

17. Gmail View
Message list: compact table — FROM, SUBJECT, DATE, snippet preview. Click row to expand inline showing full message. Compose section: TO input with email chips, expandable CC/BCC fields, subject input, body textarea (plain text and HTML toggle). "SEND" primary button. Sent confirmation: toast notification with green accent.

18. Google Drive / Sheets View
Drive: File list table — NAME (with type icon from material symbols), MODIFIED, ACTIONS (view, download). "CREATE FILE" section: name input, type dropdown (Doc, Sheet, Folder), folder selector, content textarea. "CREATE" button.

Sheets: Two sections. Read: spreadsheet ID input, range input (e.g., "Sheet1!A1:D10"), "READ" button, results rendered as a formatted table below. Write: spreadsheet ID input, range input, editable data grid (rows and columns of inputs), "WRITE" button.

19. Admin Panel
Tab bar: WORKSPACES / COSTS / SYSTEM.

Workspaces tab: Table: CLIENT, DISPLAY NAME, EMAIL, STATUS (badge with dot), CREATED, SESSION VERSION, BILLING STATUS. Row actions as icon buttons: deactivate (pause icon), reset password (key icon), bump session version (refresh icon). "CREATE WORKSPACE" secondary button top right opens modal: display name, email, password, client slug (auto-generated from display name, editable).

Costs tab: Bar chart showing daily API spend for last 30 days. #0a0a0f bg, accent blue bars, white/10% grid lines, white/10% axis labels. Cards row below: TOTAL THIS MONTH (large number), BUDGET REMAINING (large number, red if low), AVG DAILY (number). Per-workspace breakdown table: WORKSPACE, MESSAGES, TOKENS IN, TOKENS OUT, COST, LAST ACTIVE. Budget threshold setting: input for dollar amount + "SET ALERT" button.

System tab: Three status cards in a row: API STATUS, AUTH STATUS, STORAGE STATUS. Each shows service name, status dot with glow, uptime percentage. Rate limit display: current counts vs limits for REST (200/min per IP), WebSocket (30 msg/min per connection), Login (5/min) — shown as progress bars. Recent errors table: TIMESTAMP, ERROR, WORKSPACE, TOOL — last 25 entries, most recent first.

20. Settings Page
Profile section: Display name input, email input (read-only with lock icon), password change form (current password, new password, confirm). "UPDATE" button.

Notifications section: Toggle switches with labels: Campaign Completion Alerts, Budget Threshold Alerts, Security Alerts, Weekly Performance Digest. Each toggle is a small switch — accent blue when on, white/10% when off.

API section: API key display — masked with dots, "REVEAL" ghost button shows full key for 10 seconds, "REGENERATE" destructive button with confirmation modal.

Danger zone section: Red 1px top border separating it. "DELETE WORKSPACE" destructive button. Confirmation modal requires typing workspace name to confirm. Warning text in white/25%.

21. DNS Setup View
When dns_setup_plan runs: rendered table of DNS records to create. Columns: TYPE (A/AAAA/CNAME/MX/TXT), NAME, VALUE, TTL, PURPOSE. Each row is a #0a0a0f card. Below: provider-specific connection links/instructions for Cloudflare and Route 53. Copy buttons per record value.

22. MCP Connection Status
Accessible from Settings. Small section: connection status dot + "CONNECTED" / "DISCONNECTED" label. Authenticated workspace name. Tools exposed count. Resources available count. Last tool call timestamp. Token display (masked, first 4 and last 4 chars visible). "COPY MCP CONFIG" button that copies the JSON config snippet to clipboard.

23. Mobile Responsive States
Sidebar collapses to bottom tab bar (5 icons: Chat, Library, Analytics, Integrations, Settings)
Chat thread goes full viewport width
Input bar fixed to bottom above tab bar
Tool call cards stack vertically, full width
Campaign output channel tabs become a dropdown selector
Analytics metric cards stack 2x2 then 1-column
Tables become horizontally scrollable with fixed first column
Right context panel becomes a full-screen overlay triggered by button
Calendar view switches to list view on small screens
Multi-agent pipeline visualization switches from horizontal to vertical
24. Empty States
No illustrations. No emojis. Text-only empty states centered in their container:

No sessions: "NO SESSIONS" label, "Start a conversation to begin." in white/25%, "NEW SESSION" primary button
No campaigns: "NO SAVED CAMPAIGNS" label, "Campaign assets will appear here after generation." in white/25%
No integrations: "NO PLATFORMS CONNECTED" label, "Connect an ad platform to pull performance data." in white/25%, "VIEW INTEGRATIONS" secondary button
No brand memory: "NO BRAND CONTEXT" label, "Onboard your brand to personalize every output." in white/25%, "START ONBOARDING" primary button
No ad data: "NO PERFORMANCE DATA" label, "Import a report or connect an ad platform." in white/25%
25. Loading States
Full page load: NXFLO logo (cube) centered, subtle opacity pulse (0.3 to 0.6), no text
Section loading: skeleton blocks matching expected content layout, #111118 with opacity pulse
Tool execution inline: thin accent spinner (circular, 2px stroke) + tool name in uppercase + elapsed time counter incrementing
Campaign generation: the multi-agent pipeline visualization with animated progress — active phase has pulsing accent left border, connecting lines animate as dashes flowing left to right
Data fetching: "LOADING" label with three-dot pulse after it
26. Error States
API error: toast bottom-right, 1px border, red left edge 2px, error message in white, "RETRY" ghost button
Connection lost: full-width banner pinned to top of content area, #0a0a0f bg, red left border, "CONNECTION LOST" label + "Reconnecting..." in white/25% + attempt counter
Rate limited: modal, "RATE LIMITED" header, explanation text, countdown timer showing seconds until retry, "OK" button
Auth expired: redirect to login page, "SESSION EXPIRED" label above login form, auto-focused email input
Tool failure: inline in chat, tool call card shows red diamond + "FAILED" status, expanded output shows error message, "RETRY" ghost button on the card
27. Keyboard Shortcuts Overlay
Triggered by "?" key. Modal listing all shortcuts in two columns. Each shortcut: key combo in Space Grotesk inside a bordered inline badge + description. Groups: NAVIGATION, CHAT, LIBRARY, GENERAL. "ESC" or click outside to close.

Global layout: Fixed left sidebar (240px), fluid center content area, optional right context panel (400px). No top header bar — sidebar handles all navigation. Content area padded 24px all sides. Max content width 1200px centered within the fluid area. Scrollbars styled dark (#111118 thumb, transparent track). All transitions 200ms ease. Focus rings use accent blue 1px outline offset 2px. Selection highlight uses accent blue at 20% opacity.
