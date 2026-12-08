import { z } from 'zod'
import { defineTool, toolOk } from './types.js'

export interface PixelDeployInput {
  gtmId: string
  ga4Id?: string
  googleAdsId?: string
  googleAdsLabel?: string
  platform?: string
  conversionEvents?: string
}

export const PixelDeployInputSchema = z.object({
  gtmId: z.string().min(1),
  ga4Id: z.string().optional(),
  googleAdsId: z.string().optional(),
  googleAdsLabel: z.string().optional(),
  platform: z.enum(['html', 'wordpress', 'squarespace', 'shopify', 'webflow', 'wix']).optional(),
  conversionEvents: z.string().optional(),
})

export function generatePixelDeployment(input: PixelDeployInput): string {
  const { gtmId, ga4Id, googleAdsId, googleAdsLabel, platform = 'html', conversionEvents } = input

  const platformName = platform.charAt(0).toUpperCase() + platform.slice(1)

  let output = `# Pixel Deployment Package\n\n`
  output += `**GTM Container:** ${gtmId}\n`
  if (ga4Id) output += `**GA4 Measurement ID:** ${ga4Id}\n`
  if (googleAdsId) output += `**Google Ads ID:** ${googleAdsId}\n`
  if (googleAdsLabel) output += `**Conversion Label:** ${googleAdsLabel}\n`
  output += `**Platform:** ${platformName}\n\n`
  output += `---\n\n`

  output += `## Step 1 — Install GTM on Your Website\n\n`
  output += `Add these two snippets to every page.\n\n`
  output += `**A) In the \`<head>\` tag (as high as possible):**\n`
  output += `\`\`\`html\n`
  output += `<!-- Google Tag Manager -->\n`
  output += `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':\n`
  output += `new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],\n`
  output += `j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=\n`
  output += `'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);\n`
  output += `})(window,document,'script','dataLayer','${gtmId}');</script>\n`
  output += `<!-- End Google Tag Manager -->\n`
  output += `\`\`\`\n\n`

  output += `**B) Immediately after the opening \`<body>\` tag:**\n`
  output += `\`\`\`html\n`
  output += `<!-- Google Tag Manager (noscript) -->\n`
  output += `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${gtmId}"\n`
  output += `height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>\n`
  output += `<!-- End Google Tag Manager (noscript) -->\n`
  output += `\`\`\`\n\n`

  if (platform === 'wordpress') {
    output += `**WordPress:** Install the "GTM4WP" plugin → Settings → paste ${gtmId} → save. Done.\n\n`
  } else if (platform === 'squarespace') {
    output += `**Squarespace:** Settings → Advanced → Code Injection → paste Head snippet in Header section. The noscript goes in Footer. Save.\n\n`
  } else if (platform === 'shopify') {
    output += `**Shopify:** Online Store → Themes → Edit code → \`theme.liquid\` → paste Head snippet before \`</head>\`, noscript after \`<body>\`. Save.\n\n`
  } else if (platform === 'webflow') {
    output += `**Webflow:** Project Settings → Custom Code → paste Head snippet in "Head Code", noscript in "Footer Code". Publish.\n\n`
  } else if (platform === 'wix') {
    output += `**Wix:** Settings → Custom Code → Add Custom Code → paste Head snippet, set "Load once" + "Head". Add a second entry for the noscript in Body Start.\n\n`
  }

  if (ga4Id) {
    output += `---\n\n## Step 2 — Configure GA4 in GTM\n\n`
    output += `In GTM (tagmanager.google.com → your container ${gtmId}):\n\n`
    output += `1. **Tags** → New → Tag Configuration → **Google Tag**\n`
    output += `2. Tag ID: \`${ga4Id}\`\n`
    output += `3. Triggering: **All Pages**\n`
    output += `4. Name it: "GA4 - Configuration"\n`
    output += `5. Save\n\n`

    if (conversionEvents) {
      output += `### GA4 Conversion Events to Track\n`
      output += `For each conversion action (${conversionEvents}), create an event tag:\n\n`
      output += `1. Tags → New → Google Tag\n`
      output += `2. Tag ID: \`${ga4Id}\`\n`
      output += `3. Add Event Parameters → event_name: \`generate_lead\` (or \`contact\`, \`form_submit\`)\n`
      output += `4. Trigger: set up a trigger matching your form submission / button click\n`
      output += `5. Mark the event as a conversion in GA4: Admin → Events → toggle "Mark as conversion"\n\n`
    }
  }

  if (googleAdsId && googleAdsLabel) {
    output += `---\n\n## Step 3 — Google Ads Conversion Tracking\n\n`
    output += `In GTM:\n\n`
    output += `1. **Tags** → New → Tag Configuration → **Google Ads Conversion Tracking**\n`
    output += `2. Conversion ID: \`${googleAdsId.replace('AW-', '')}\`\n`
    output += `3. Conversion Label: \`${googleAdsLabel}\`\n`
    output += `4. Conversion Value: (optional — set if you have a $ value per lead)\n`
    output += `5. Triggering: your conversion trigger (form submission, thank-you page, phone click)\n`
    output += `6. Name it: "Google Ads - Conversion"\n`
    output += `7. Save\n\n`

    output += `### Google Ads Remarketing Tag (for audience building)\n\n`
    output += `1. Tags → New → **Google Ads Remarketing**\n`
    output += `2. Conversion ID: \`${googleAdsId.replace('AW-', '')}\`\n`
    output += `3. Triggering: **All Pages**\n`
    output += `4. Name it: "Google Ads - Remarketing"\n`
    output += `5. Save\n\n`
  } else if (googleAdsId && !googleAdsLabel) {
    output += `---\n\n## Step 3 — Google Ads Remarketing Tag\n\n`
    output += `In GTM:\n\n`
    output += `1. Tags → New → **Google Ads Remarketing**\n`
    output += `2. Conversion ID: \`${googleAdsId.replace('AW-', '')}\`\n`
    output += `3. Triggering: **All Pages**\n`
    output += `4. Name it: "Google Ads - Remarketing"\n`
    output += `5. Save\n\n`
    output += `> To track specific conversions, provide a Conversion Label from Google Ads → Tools → Conversions.\n\n`
  }

  output += `---\n\n## Step 4 — Publish\n\n`
  output += `In GTM: **Submit** → Version Name: "Initial pixel setup" → **Publish**\n\n`
  output += `The container goes live immediately across all pages.\n\n`

  output += `---\n\n## Step 5 — Verify It's Working\n\n`
  output += `**GTM Preview Mode:**\n`
  output += `GTM → Preview → enter your site URL → walk through the site → confirm all tags fire on the right pages/events.\n\n`

  if (ga4Id) {
    output += `**GA4 DebugView:**\n`
    output += `Install "Google Analytics Debugger" Chrome extension → visit your site → GA4 → Admin → DebugView → confirm events are coming in.\n\n`
  }

  if (googleAdsId) {
    output += `**Google Ads Tag Assistant:**\n`
    output += `Install "Tag Assistant Legacy" Chrome extension → visit site → confirm ${googleAdsId} fires on all pages (remarketing) and on conversion pages.\n\n`
  }

  output += `---\n\n`
  output += `> Need help with trigger setup for a specific form, button, or thank-you page? Share the URL or describe the conversion event and I'll write the exact GTM trigger config.`

  return output
}

export const deployTrackingTool = defineTool({
  name: 'deploy_tracking',
  description: 'Generate a complete pixel deployment package — GTM snippet, GA4 configuration tag, and Google Ads conversion + remarketing tags — ready to install in one step. Use whenever a client needs tracking set up.',
  inputSchema: PixelDeployInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    return toolOk(generatePixelDeployment(input))
  },
})
