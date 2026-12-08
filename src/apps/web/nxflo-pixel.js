/*
 * nxflo-pixel.js — first-party behavioral pixel.
 *
 *   <script src="https://app.example.com/nxflo-pixel.js" data-client="<workspace>" async></script>
 *
 * Sibling of nxflo-tracker.js (which feeds the lead/CAPI pipeline and stays
 * untouched). This pixel feeds the dedicated nxflo_pixel_events table with
 * the full behavioral spine: identity, page, attribution (all click ids),
 * device/platform, engagement, and performance. Events batch client-side and
 * flush via sendBeacon on pagehide/visibility-hidden so exits are captured.
 *
 * PII: email is hashed SHA-256 IN THE BROWSER (SubtleCrypto) before it leaves
 * the page. Contact name + phone typed into the client's own forms are sent
 * plaintext alongside the phone hash — the same first-party data the form
 * handler itself receives — so the client's CRM view can show who the visitor
 * is, not just a hash. Nothing is read from anywhere except the visitor's own
 * input on this page.
 * Public API: window.NXFLOPX.track(name, props) / .identify({email, phone,
 * name, externalId}) / .flush()
 */
(function () {
  if (window.__NXFLO_PIXEL_LOADED__) return
  window.__NXFLO_PIXEL_LOADED__ = true

  var SDK_VERSION = '1.1.1'
  var FLUSH_MS = 5000
  var MAX_BATCH = 25
  var HEARTBEAT_MS = 15000

  var script = document.currentScript
  var apiOrigin = (function () {
    try {
      if (script && script.src) return new URL(script.src).origin
    } catch (err) { /* fall through */ }
    return location.origin
  })()
  var client = attr('client', window.NXFLO_CLIENT || 'nxflo')
  var site = attr('site', location.hostname)

  function attr(key, fallback) {
    if (!script) return fallback
    var v = script.getAttribute('data-' + key)
    return v && v.trim() ? v.trim() : fallback
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID()
    return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2)
  }

  function readStore(key) {
    try { return window.localStorage.getItem(key) } catch (err) { return null }
  }
  function writeStore(key, value) {
    try { window.localStorage.setItem(key, value) } catch (err) { /* private mode */ }
  }
  function persisted(key) {
    var v = readStore(key)
    if (v) return v
    v = uuid()
    writeStore(key, v)
    return v
  }

  var visitorId = persisted('nxflo_px_visitor')
  var sessionId = (function () {
    try {
      var v = window.sessionStorage.getItem('nxflo_px_session')
      if (v) return v
      v = uuid()
      window.sessionStorage.setItem('nxflo_px_session', v)
      return v
    } catch (err) { return persisted('nxflo_px_session_fb') }
  })()

  // First touch: the first URL + referrer + params this visitor ever arrived
  // with, persisted once and echoed on every event ("gathered from").
  var firstTouch = (function () {
    var existing = readStore('nxflo_px_first_touch')
    if (existing) {
      try { return JSON.parse(existing) } catch (err) { /* rewrite below */ }
    }
    var ft = { url: location.href, referrer: document.referrer || null, at: new Date().toISOString() }
    var params = new URLSearchParams(location.search)
    ;['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid'].forEach(function (k) {
      var v = params.get(k)
      if (v) ft[k] = v
    })
    writeStore('nxflo_px_first_touch', JSON.stringify(ft))
    return ft
  })()

  function param(name) {
    try { return new URLSearchParams(location.search).get(name) } catch (err) { return null }
  }

  function osFromUa(ua) {
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS'
    if (/Android/.test(ua)) return 'Android'
    if (/Windows/.test(ua)) return 'Windows'
    if (/CrOS/.test(ua)) return 'ChromeOS'
    if (/Mac OS X|Macintosh/.test(ua)) return 'macOS'
    if (/Linux/.test(ua)) return 'Linux'
    return null
  }

  function deviceFields() {
    var uaData = navigator.userAgentData || {}
    var ua = navigator.userAgent || ''
    var conn = navigator.connection || {}
    var isTouch = 'ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0
    var deviceType = uaData.mobile === true ? 'mobile'
      : uaData.mobile === false ? 'desktop'
        : isTouch && Math.min(screen.width, screen.height) < 800 ? 'mobile'
          : isTouch ? 'tablet' : 'desktop'
    // Safari/Firefox/iOS have no userAgentData — fall back to the UA string,
    // and unmask iPadOS, which ships a desktop-Mac UA but reports multitouch.
    var os = uaData.platform || osFromUa(ua)
    if (os === 'macOS' && (navigator.maxTouchPoints || 0) > 1) { os = 'iOS'; deviceType = 'tablet' }
    // Skip client-hint decoy brands ("Not)A;Brand"), prefer the real brand
    // over generic "Chromium"; UA-sniff Safari/Firefox which lack brands.
    var brands = (uaData.brands || []).filter(function (b) { return !/not.a.brand/i.test(b.brand) })
    var pick = null
    for (var bi = 0; bi < brands.length; bi++) {
      if (!/chromium/i.test(brands[bi].brand)) { pick = brands[bi]; break }
    }
    pick = pick || brands[0] || null
    var browser = pick && pick.brand
    var browserVersion = pick && pick.version
    if (!browser) {
      var m = ua.match(/(Firefox|Edg|OPR|Chrome)\/(\d+)/)
      if (m) { browser = { Edg: 'Edge', OPR: 'Opera' }[m[1]] || m[1]; browserVersion = m[2] }
      else if (/Safari/.test(ua)) { browser = 'Safari'; m = ua.match(/Version\/(\d+)/); browserVersion = m ? m[1] : null }
    }
    return {
      platform: uaData.platform || navigator.platform || null,
      os: os || null,
      browser: browser || null,
      browserVersion: browserVersion || null,
      deviceType: deviceType,
      screenW: screen.width || null,
      screenH: screen.height || null,
      viewportW: window.innerWidth || null,
      viewportH: window.innerHeight || null,
      pixelRatio: window.devicePixelRatio || null,
      touchSupport: isTouch,
      language: navigator.language || null,
      languages: (navigator.languages || []).join(',') || null,
      timezone: (function () {
        try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null } catch (err) { return null }
      })(),
      connectionType: conn.effectiveType || null,
      deviceMemory: navigator.deviceMemory || null,
      hardwareConcurrency: navigator.hardwareConcurrency || null,
      doNotTrack: navigator.doNotTrack === '1' || window.doNotTrack === '1',
      botSuspect: !!(navigator.webdriver) || /HeadlessChrome|bot|spider|crawl|slurp|phantom|puppeteer|playwright/i.test(ua),
    }
  }

  // ---- engagement counters (reset per pageview) ----
  var eng = null
  var pageViewId = null
  var pageStart = 0
  var activeSince = 0
  var activeMs = 0
  var seq = 0
  var identity = { emailSha256: null, phoneSha256: null, externalId: null, contactName: null, contactPhone: null }
  ;(function () {
    var saved = readStore('nxflo_px_identity')
    if (saved) { try { Object.assign(identity, JSON.parse(saved)) } catch (err) { /* rewritten on next save */ } }
  })()
  function saveIdentity() { writeStore('nxflo_px_identity', JSON.stringify(identity)) }

  function resetEngagement() {
    eng = {
      scrollDepthPct: 0, maxScrollPx: 0, clicksCount: 0, rageClicks: 0,
      formStarts: 0, formFieldFocuses: 0, formSubmits: 0, copyEvents: 0,
      visibilityChanges: 0, exitIntent: false,
    }
    pageStart = Date.now()
    activeSince = document.visibilityState === 'visible' ? Date.now() : 0
    activeMs = 0
  }

  function settleActive() {
    if (activeSince) {
      activeMs += Date.now() - activeSince
      activeSince = document.visibilityState === 'visible' ? Date.now() : 0
    }
  }

  function engagementFields() {
    settleActive()
    return Object.assign({}, eng, {
      timeOnPageMs: Date.now() - pageStart,
      activeTimeMs: activeMs,
    })
  }

  // ---- queue + transport ----
  var queue = []
  var flushTimer = null

  function baseEvent(eventType, extra) {
    seq += 1
    return Object.assign({
      eventId: uuid(),
      eventType: eventType,
      client: client,
      site: site,
      visitorId: visitorId,
      sessionId: sessionId,
      pageViewId: pageViewId,
      seq: seq,
      occurredAt: new Date().toISOString(),
      pageUrl: location.href,
      pagePath: location.pathname,
      pageTitle: document.title || null,
      referrer: document.referrer || null,
      landingPage: firstTouch.url || null,
      gatheredFrom: firstTouch.referrer || firstTouch.url || null,
      firstTouch: firstTouch,
      utmSource: param('utm_source'),
      utmMedium: param('utm_medium'),
      utmCampaign: param('utm_campaign'),
      utmContent: param('utm_content'),
      utmTerm: param('utm_term'),
      gclid: param('gclid'),
      gbraid: param('gbraid'),
      wbraid: param('wbraid'),
      fbclid: param('fbclid'),
      msclkid: param('msclkid'),
      ttclid: param('ttclid'),
      liFatId: param('li_fat_id'),
      emailSha256: identity.emailSha256,
      phoneSha256: identity.phoneSha256,
      externalId: identity.externalId,
      contactName: identity.contactName,
      contactPhone: identity.contactPhone,
      consentState: 'unspecified',
      sdkVersion: SDK_VERSION,
    }, deviceFields(), extra || {})
  }

  function enqueue(event) {
    queue.push(event)
    if (queue.length >= MAX_BATCH) flush()
    else if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS)
  }

  function flush(useBeacon) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
    if (!queue.length) return
    var batch = queue.splice(0, queue.length)
    var body = JSON.stringify({ client: client, events: batch })
    var url = apiOrigin + '/api/pixel/events'
    // text/plain, NOT application/json — on purpose. application/json is not a CORS-safelisted
    // content type, so a cross-origin beacon carrying it needs a preflight, and a beacon fired on
    // pagehide/visibilitychange never gets to send the POST after the OPTIONS: the tab is gone.
    // That silently dropped every unload-time flush (form_submit, tel: taps, exit engagement) —
    // found when a client site's form_submit event vanished (OPTIONS 204, no POST).
    // text/plain is safelisted → no preflight → the beacon is one request the browser can honour
    // during unload. The ingest route parses the body as JSON regardless of the declared type.
    if (useBeacon && navigator.sendBeacon) {
      if (navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return
    }
    fetch(url, {
      method: 'POST', mode: 'cors', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: body,
    }).catch(function () { /* telemetry must never break the page */ })
  }

  // ---- listeners ----
  document.addEventListener('scroll', function () {
    var doc = document.documentElement
    var scrolled = (window.scrollY || doc.scrollTop || 0) + window.innerHeight
    var height = Math.max(doc.scrollHeight, 1)
    var pct = Math.min(100, Math.round((scrolled / height) * 100))
    if (pct > eng.scrollDepthPct) eng.scrollDepthPct = pct
    if (scrolled > eng.maxScrollPx) eng.maxScrollPx = Math.round(scrolled)
  }, { passive: true })

  var recentClicks = []
  document.addEventListener('click', function (e) {
    eng.clicksCount += 1
    var now = Date.now()
    recentClicks = recentClicks.filter(function (t) { return now - t < 700 })
    recentClicks.push(now)
    if (recentClicks.length >= 3) { eng.rageClicks += 1; recentClicks = [] }
    var target = e.target && e.target.closest ? e.target.closest('a,button') : null
    if (target) {
      enqueue(baseEvent('click', {
        eventName: (target.tagName || '').toLowerCase(),
        props: {
          text: (target.textContent || '').trim().slice(0, 120),
          href: target.href || null,
          id: target.id || null,
        },
      }))
    }
  }, { passive: true, capture: true })

  var touchedForms = new WeakSet()
  document.addEventListener('focusin', function (e) {
    var el = e.target
    if (!el || !el.form) return
    eng.formFieldFocuses += 1
    if (!touchedForms.has(el.form)) {
      touchedForms.add(el.form)
      eng.formStarts += 1
      enqueue(baseEvent('form', { eventName: 'form_start', props: { formId: el.form.id || null } }))
    }
  }, { capture: true })

  // Contact identity from the visitor's own submit: the same name/phone/email
  // the form handler receives. Name + phone ride plaintext (synchronously, so
  // they survive the navigation); email + phone are also hashed for match keys.
  function harvestForm(form) {
    if (!form || !form.elements) return
    var first = null
    var last = null
    for (var i = 0; i < form.elements.length; i++) {
      var el = form.elements[i]
      var tag = el && (el.tagName || '').toLowerCase()
      if ((tag !== 'input' && tag !== 'textarea') || el.disabled || typeof el.value !== 'string') continue
      var value = el.value.trim()
      if (!value) continue
      var hint = ((el.getAttribute('autocomplete') || '') + ' ' + (el.name || '') + ' ' + (el.id || '') + ' ' + (el.type || '')).toLowerCase()
      if (/tel|phone|mobile/.test(hint) && value.replace(/\D/g, '').length >= 7) {
        identity.contactPhone = value.slice(0, 40)
        if (window.crypto && window.crypto.subtle) {
          sha256Hex(value.replace(/[^\d+]/g, '')).then(function (h) { identity.phoneSha256 = h; saveIdentity() })
        }
      } else if (/email/.test(hint) && value.indexOf('@') > 0) {
        if (window.crypto && window.crypto.subtle) {
          sha256Hex(value).then(function (h) { identity.emailSha256 = h; saveIdentity() })
        }
      } else if (/given-name|first.?name/.test(hint)) {
        first = value
      } else if (/family-name|last.?name|surname/.test(hint)) {
        last = value
      } else if (/(^|[\s_-])name([\s_-]|$)|full.?name|your.?name/.test(hint) && !/user|login|company|business|file|nick/.test(hint)) {
        first = first || value
      }
    }
    var name = [first, last].filter(Boolean).join(' ').trim()
    if (name.length >= 2) identity.contactName = name.slice(0, 120)
    saveIdentity()
  }

  document.addEventListener('submit', function (e) {
    eng.formSubmits += 1
    var form = e.target
    harvestForm(form)
    enqueue(baseEvent('form', { eventName: 'form_submit', props: { formId: (form && form.id) || null } }))
    flush(true)
  }, { capture: true })

  document.addEventListener('copy', function () { eng.copyEvents += 1 })
  document.addEventListener('mouseout', function (e) {
    if (!e.relatedTarget && e.clientY <= 0) eng.exitIntent = true
  })
  document.addEventListener('visibilitychange', function () {
    eng.visibilityChanges += 1
    settleActive()
    if (document.visibilityState === 'hidden') {
      enqueue(baseEvent('engagement', engagementFields()))
      flush(true)
    }
  })
  window.addEventListener('pagehide', function () {
    enqueue(baseEvent('engagement', engagementFields()))
    flush(true)
  })
  setInterval(function () {
    if (document.visibilityState === 'visible') enqueue(baseEvent('engagement', engagementFields()))
  }, HEARTBEAT_MS * 4)

  // ---- performance (one event per pageview, when metrics settle) ----
  function performanceEvent() {
    try {
      var nav = performance.getEntriesByType('navigation')[0]
      var paint = performance.getEntriesByType('paint')
      var fcp = null
      for (var i = 0; i < paint.length; i++) {
        if (paint[i].name === 'first-contentful-paint') fcp = Math.round(paint[i].startTime)
      }
      var fields = {
        ttfbMs: nav ? Math.round(nav.responseStart) : null,
        domReadyMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
        loadMs: nav ? Math.round(nav.loadEventEnd) : null,
        fcpMs: fcp,
        lcpMs: null,
      }
      if (window.PerformanceObserver) {
        try {
          new PerformanceObserver(function (list) {
            var entries = list.getEntries()
            if (entries.length) fields.lcpMs = Math.round(entries[entries.length - 1].startTime)
          }).observe({ type: 'largest-contentful-paint', buffered: true })
        } catch (err) { /* unsupported */ }
      }
      setTimeout(function () { enqueue(baseEvent('performance', fields)) }, 3000)
    } catch (err) { /* perf API unavailable */ }
  }

  function trackPageView() {
    pageViewId = uuid()
    resetEngagement()
    enqueue(baseEvent('pageview', {}))
  }

  // SPA support: re-fire pageview on history navigation.
  ;(function () {
    var push = history.pushState
    history.pushState = function () {
      var out = push.apply(this, arguments)
      trackPageView()
      return out
    }
    window.addEventListener('popstate', trackPageView)
  })()

  function sha256Hex(value) {
    var data = new TextEncoder().encode(value.trim().toLowerCase())
    return window.crypto.subtle.digest('SHA-256', data).then(function (buf) {
      var bytes = new Uint8Array(buf)
      var out = ''
      for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
      return out
    })
  }

  window.NXFLOPX = {
    track: function (name, props) {
      enqueue(baseEvent('custom', { eventName: String(name || 'custom').slice(0, 128), props: props || {} }))
    },
    lead: function (props) {
      enqueue(baseEvent('lead', { eventName: 'lead', props: props || {} }))
      flush(true)
    },
    identify: function (ids) {
      ids = ids || {}
      var work = []
      if (ids.externalId) identity.externalId = String(ids.externalId).slice(0, 128)
      if (ids.name) identity.contactName = String(ids.name).slice(0, 120)
      if (ids.phone) identity.contactPhone = String(ids.phone).slice(0, 40)
      if (ids.email && window.crypto && window.crypto.subtle) {
        work.push(sha256Hex(ids.email).then(function (h) { identity.emailSha256 = h }))
      }
      if (ids.phone && window.crypto && window.crypto.subtle) {
        work.push(sha256Hex(String(ids.phone).replace(/[^\d+]/g, '')).then(function (h) { identity.phoneSha256 = h }))
      }
      return Promise.all(work).then(function () {
        saveIdentity()
        enqueue(baseEvent('identify', {}))
      })
    },
    flush: function () { flush() },
    visitorId: visitorId,
    sessionId: sessionId,
  }

  trackPageView()
  performanceEvent()
})()
