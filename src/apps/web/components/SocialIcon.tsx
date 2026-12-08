import { ICON_SOURCE, type SimpleIcon } from './socialIconData'

const LINKEDIN_PATH =
  'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.063 2.063 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z'

// Lookup keyed by both canonical display name (e.g. "Google Ads") and slug
// (e.g. "google-ads"). The app's Integrations component uses slugs internally
// so we accept both so callers can pass whichever they already have.
const ICONS: Record<string, SimpleIcon> = {
  // Ad platforms / paid media
  meta: ICON_SOURCE.meta,
  Meta: ICON_SOURCE.meta,
  facebook: ICON_SOURCE.facebook,
  Facebook: ICON_SOURCE.facebook,
  instagram: ICON_SOURCE.instagram,
  Instagram: ICON_SOURCE.instagram,
  x: ICON_SOURCE.x,
  X: ICON_SOURCE.x,
  twitter: ICON_SOURCE.x,
  Twitter: ICON_SOURCE.x,
  threads: ICON_SOURCE.threads,
  Threads: ICON_SOURCE.threads,
  tiktok: ICON_SOURCE.tiktok,
  TikTok: ICON_SOURCE.tiktok,
  pinterest: ICON_SOURCE.pinterest,
  Pinterest: ICON_SOURCE.pinterest,
  snapchat: ICON_SOURCE.snapchat,
  Snapchat: ICON_SOURCE.snapchat,
  youtube: ICON_SOURCE.youtube,
  YouTube: ICON_SOURCE.youtube,
  reddit: ICON_SOURCE.reddit,
  Reddit: ICON_SOURCE.reddit,
  'google-ads': ICON_SOURCE.googleAds,
  'Google Ads': ICON_SOURCE.googleAds,
  linkedin: { path: LINKEDIN_PATH, hex: '0A66C2' },
  LinkedIn: { path: LINKEDIN_PATH, hex: '0A66C2' },
  // Analytics
  ga4: ICON_SOURCE.googleAnalytics,
  GA4: ICON_SOURCE.googleAnalytics,
  gtm: ICON_SOURCE.googleTagManager,
  GTM: ICON_SOURCE.googleTagManager,
  google: ICON_SOURCE.google,
  Google: ICON_SOURCE.google,
  'google-gmail': ICON_SOURCE.google,
  Gmail: ICON_SOURCE.google,
  'google-drive': ICON_SOURCE.google,
  Drive: ICON_SOURCE.google,
  'google-sheets': ICON_SOURCE.google,
  Sheets: ICON_SOURCE.google,
  'google-adsense': ICON_SOURCE.google,
  AdSense: ICON_SOURCE.google,
  'google-calendar': ICON_SOURCE.google,
  Calendar: ICON_SOURCE.google,
  'Google Workspace': ICON_SOURCE.google,
  // Messaging / community
  whatsapp: ICON_SOURCE.whatsapp,
  WhatsApp: ICON_SOURCE.whatsapp,
  telegram: ICON_SOURCE.telegram,
  Telegram: ICON_SOURCE.telegram,
  discord: ICON_SOURCE.discord,
  Discord: ICON_SOURCE.discord,
  // Commerce / payments / email
  shopify: ICON_SOURCE.shopify,
  Shopify: ICON_SOURCE.shopify,
  stripe: ICON_SOURCE.stripe,
  Stripe: ICON_SOURCE.stripe,
  square: ICON_SOURCE.square,
  Square: ICON_SOURCE.square,
  etsy: ICON_SOURCE.etsy,
  Etsy: ICON_SOURCE.etsy,
  mailchimp: ICON_SOURCE.mailchimp,
  Mailchimp: ICON_SOURCE.mailchimp,
  hubspot: ICON_SOURCE.hubspot,
  HubSpot: ICON_SOURCE.hubspot,
  // Dev / creative / audio-video
  github: ICON_SOURCE.github,
  GitHub: ICON_SOURCE.github,
  gitlab: ICON_SOURCE.gitlab,
  GitLab: ICON_SOURCE.gitlab,
  figma: ICON_SOURCE.figma,
  Figma: ICON_SOURCE.figma,
  behance: ICON_SOURCE.behance,
  Behance: ICON_SOURCE.behance,
  dribbble: ICON_SOURCE.dribbble,
  Dribbble: ICON_SOURCE.dribbble,
  vimeo: ICON_SOURCE.vimeo,
  Vimeo: ICON_SOURCE.vimeo,
  spotify: ICON_SOURCE.spotify,
  Spotify: ICON_SOURCE.spotify,
  twitch: ICON_SOURCE.twitch,
  Twitch: ICON_SOURCE.twitch,
  notion: ICON_SOURCE.notion,
  Notion: ICON_SOURCE.notion,
}

interface SocialIconProps {
  name: string
  size?: number
  /**
   * Render the platform's official brand colour instead of `currentColor`.
   * Defaults to monochrome so chips inherit the surrounding text colour.
   */
  brandColor?: boolean
  style?: React.CSSProperties
  className?: string
}

// Display name → first-letter map for the small set of platforms simple-icons
// dropped due to brand-licensing (Slack, Amazon, Klaviyo, Salesforce). Falls
// through to deriving from `name` itself so any unknown platform still chips.
const FALLBACK_LETTER: Record<string, string> = {
  slack: 'S',
  Slack: 'S',
  amazon: 'A',
  Amazon: 'A',
  klaviyo: 'K',
  Klaviyo: 'K',
  salesforce: 'S',
  Salesforce: 'S',
}

export function SocialIcon({ name, size = 14, brandColor = false, style, className }: SocialIconProps) {
  const icon = ICONS[name]
  if (icon) {
    return (
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill={brandColor ? `#${icon.hex}` : 'currentColor'}
        aria-hidden="true"
        className={className}
        style={style}
      >
        <path d={icon.path} />
      </svg>
    )
  }
  const letter = FALLBACK_LETTER[name] ?? name.replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase() ?? '?'
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      style={style}
    >
      <rect x="1" y="1" width="22" height="22" rx="4" ry="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <text
        x="12"
        y="16"
        textAnchor="middle"
        fontFamily="'Inter', -apple-system, system-ui, sans-serif"
        fontSize="13"
        fontWeight="700"
        fill="currentColor"
      >
        {letter}
      </text>
    </svg>
  )
}
