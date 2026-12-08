export interface CAPIConfig {
  pixelId: string
  accessToken: string
  testEventCode?: string
  connectedAt: string
  updatedAt: string
}

export type CAPIEventName =
  | 'Purchase'
  | 'Lead'
  | 'CompleteRegistration'
  | 'InitiateCheckout'
  | 'AddToCart'
  | 'ViewContent'
  | 'Contact'
  | 'Schedule'
  | 'SubmitApplication'
  | 'Subscribe'
  | 'StartTrial'
  | 'Search'
  | 'AddPaymentInfo'
  | 'PageView'

export type CAPIActionSource =
  | 'website'
  | 'app'
  | 'phone_call'
  | 'chat'
  | 'email'
  | 'other'
  | 'system_generated'
  | 'business_messaging'

export interface CAPIUserParams {
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  city?: string
  state?: string
  zip?: string
  country?: string
  externalId?: string
  clientIpAddress?: string
  clientUserAgent?: string
  fbc?: string
  fbp?: string
}

export interface CAPIEventParams {
  eventName: CAPIEventName
  actionSource?: CAPIActionSource
  eventSourceUrl?: string
  eventId?: string
  value?: number
  currency?: string
  contentType?: string
  contentIds?: string[]
  orderId?: string
  userData: CAPIUserParams
  customData?: Record<string, unknown>
}

export interface CAPISendResult {
  success: boolean
  eventsReceived?: number
  messages?: string[]
  fbTraceId?: string
  error?: string
}
