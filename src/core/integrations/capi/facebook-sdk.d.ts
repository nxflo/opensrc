declare module 'facebook-nodejs-business-sdk' {
  export class UserData {
    setEmail(email: string): this
    setPhone(phone: string): this
    setFirstName(name: string): this
    setLastName(name: string): this
    setCity(city: string): this
    setState(state: string): this
    setZip(zip: string): this
    setCountry(country: string): this
    setExternalId(id: string): this
    setClientIpAddress(ip: string): this
    setClientUserAgent(ua: string): this
    setFbc(fbc: string): this
    setFbp(fbp: string): this
  }

  export class CustomData {
    setValue(value: number): this
    setCurrency(currency: string): this
    setContentType(type: string): this
    setContentIds(ids: string[]): this
    setOrderId(id: string): this
    setCustomProperties(props: Record<string, unknown>): this
  }

  export class ServerEvent {
    setEventName(name: string): this
    setEventTime(time: number): this
    setActionSource(source: string): this
    setUserData(data: UserData): this
    setCustomData(data: CustomData): this
    setEventSourceUrl(url: string): this
    setEventId(id: string): this
  }

  export class EventRequest {
    constructor(accessToken: string, pixelId: string)
    setEvents(events: ServerEvent[]): this
    setTestEventCode(code: string): this
    execute(): Promise<{
      events_received?: number
      messages?: string[]
      fbtrace_id?: string
    }>
  }
}
