(function () {
  if (window.__NXFLO_TRACKER_LOADED__) return
  window.__NXFLO_TRACKER_LOADED__ = true

  var script = document.currentScript
  var apiOrigin = resolveApiOrigin(script)
  var client = readConfig(script, 'client', window.NXFLO_CLIENT || 'nxflo')
  var sourcePrefix = readConfig(script, 'sourcePrefix', client + '_site')
  var visitorId = persistedId('nxflo_visitor_id', 365)
  var sessionId = sessionIdForVisit()

  function resolveApiOrigin(currentScript) {
    try {
      if (currentScript && currentScript.src) return new URL(currentScript.src).origin
    } catch (err) {
      // Fall through to the page's own origin.
    }
    return location.origin
  }

  function readConfig(currentScript, key, fallback) {
    if (!currentScript) return fallback
    var attr = currentScript.getAttribute('data-' + key.replace(/[A-Z]/g, function (letter) {
      return '-' + letter.toLowerCase()
    }))
    return attr && attr.trim() ? attr.trim() : fallback
  }

  function randomId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID()
    }
    return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2)
  }

  function persistedId(key, days) {
    var existing = readLocal(key)
    if (existing) return existing
    var value = randomId()
    writeLocal(key, value, days)
    return value
  }

  function sessionIdForVisit() {
    try {
      var existing = window.sessionStorage.getItem('nxflo_session_id')
      if (existing) return existing
      var value = randomId()
      window.sessionStorage.setItem('nxflo_session_id', value)
      return value
    } catch (err) {
      return persistedId('nxflo_session_fallback_id', 1)
    }
  }

  function readLocal(key) {
    try {
      return window.localStorage.getItem(key)
    } catch (err) {
      var match = document.cookie.match(new RegExp('(?:^|; )' + key + '=([^;]*)'))
      return match ? decodeURIComponent(match[1]) : ''
    }
  }

  function writeLocal(key, value, days) {
    try {
      window.localStorage.setItem(key, value)
    } catch (err) {
      var maxAge = days * 24 * 60 * 60
      document.cookie = key + '=' + encodeURIComponent(value) + '; Max-Age=' + maxAge + '; Path=/; SameSite=Lax'
    }
  }

  function utmPayload() {
    var keys = ['utm_source', 'utm_campaign', 'utm_medium', 'utm_content', 'utm_term', 'gclid', 'fbclid']
    var params = new URLSearchParams(window.location.search)
    var out = {}
    for (var i = 0; i < keys.length; i++) {
      var value = params.get(keys[i])
      if (value) out[keys[i]] = value
    }
    return out
  }

  function basePayload(extra) {
    // event_id is the dedup key for browser Pixel ↔ server CAPI in Meta /
    // sGTM. Caller may pre-set it (form submits already have submission_id);
    // otherwise mint a fresh UUID per call.
    var extraPayload = extra || {}
    var eventId = extraPayload.event_id || extraPayload.eventId || randomId()
    var payload = Object.assign({
      workspace_client: client,
      source_id_prefix: sourcePrefix,
      pageUrl: window.location.href,
      pageTitle: document.title,
      referer: document.referrer || null,
      visitorId: visitorId,
      sessionId: sessionId,
      occurredAt: new Date().toISOString(),
      event_id: eventId,
    }, utmPayload(), extraPayload)
    payload.event_id = eventId
    return payload
  }

  function post(path, payload) {
    var body = JSON.stringify(payload)
    var url = apiOrigin + path
    if (navigator.sendBeacon) {
      var blob = new Blob([body], { type: 'application/json' })
      if (navigator.sendBeacon(url, blob)) return Promise.resolve()
    }
    return fetch(url, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: body,
    }).then(function () { return undefined }).catch(function () { return undefined })
  }

  window.NXFLO = window.NXFLO || {}
  window.NXFLO.newEventId = randomId
  window.NXFLO.lastPageviewEventId = null
  window.NXFLO.trackPageView = function (extra) {
    var payload = basePayload(extra)
    window.NXFLO.lastPageviewEventId = payload.event_id
    // Mirror to dataLayer so sGTM web container can read the same event_id
    // for the browser Pixel call (dedupe pair with server CAPI).
    window.dataLayer = window.dataLayer || []
    window.dataLayer.push({ event: 'nxflo_pageview', event_id: payload.event_id, page_url: payload.pageUrl })
    return post('/api/events/pageview', payload)
  }
  window.NXFLO.trackLead = function (lead) {
    var payload = basePayload(lead)
    window.dataLayer = window.dataLayer || []
    window.dataLayer.push({ event: 'nxflo_lead_submit', event_id: payload.event_id })
    return post('/api/forms/lead', payload)
  }

  window.NXFLO.trackPageView()
})()
