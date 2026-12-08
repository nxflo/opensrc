/*
 * nxflo-widget.js — embeddable visitor chat assistant for client marketing sites.
 *
 * Drop ONE line on any client site (WordPress, Next.js, static HTML, anything):
 *
 *   <script src="https://app.example.com/nxflo-widget.js" data-client="acme" defer></script>
 *
 * It renders a floating chat bubble. Visitors chat with an assistant that answers
 * in that client's brand voice (POST /api/widget/chat — read-only, rate + budget
 * capped). When a visitor shares contact details, those are posted to the existing
 * lead pipeline (POST /api/forms/lead) and land in THAT client's CRM inside the
 * nxflo app, with a Meta CAPI event fired for ad attribution.
 *
 * Config (script tag data-* attributes):
 *   data-client          (required) workspace slug — scopes both chat + lead, e.g. "acme"
 *   data-primary-color   brand accent (any hex). A gradient + tints are derived from it. Default #4f46e5
 *   data-title           header title. Default "Chat with us"
 *   data-greeting        opening assistant message. Default a friendly prompt
 *   data-position        "right" (default) or "left"
 *   data-launcher-text   optional pill label beside the bubble (e.g. "Questions?")
 *   data-calendly-url    optional — adds a "Book a time" link after a lead is captured
 *   data-booking         "true" to enable the booking flow (→ /api/widget/booking → CRM)
 *   data-booking-mode    "dropoff" (default, customer brings equipment in) | "onsite" (crew visits — in-home/on-site estimate; adds a service-address field)
 *   data-booking-windows pipe-separated time-window labels, e.g. "Morning (9am–12pm)|Afternoon (12pm–3pm)" — MUST match the tenant's server-side booking.windows
 *   data-booking-days    how many days ahead the date picker allows (default 14)
 *   data-booking-location optional shop address shown in the dropoff-mode confirmation (ignored in onsite mode)
 *   data-booking-label   optional CTA label (default "Book a drop-off", or "Book a free quote" in onsite mode)
 *   data-theme           "auto" (default, follows OS) | "light" | "dark"
 *   data-api             optional API base override. Default = origin of this script
 *
 * Design: "refined depth" — frosted glass, layered shadows, a grain-textured header,
 * a gradient accent computed from the client's color, distinctive type (Bricolage
 * Grotesque + Hanken Grotesk), and a spring entrance. Self-isolated via Shadow DOM
 * so host-site CSS can't bleed in or out. Wrapped so a failure here never breaks the
 * host page.
 */
;(function () {
  'use strict'
  if (window.__nxfloWidget) return
  window.__nxfloWidget = true

  var COOKIE_RE = {} // hoisted per-name regex cache (perf)

  try {
    boot()
  } catch (err) {
    if (window.console && console.warn) console.warn('[nxflo-widget] init failed', err)
  }

  function boot() {
    var script = currentScript()
    if (!script) return
    var cfg = readConfig(script)
    if (!cfg.client) {
      if (window.console && console.warn) console.warn('[nxflo-widget] missing data-client — not mounting')
      return
    }
    deferIdle(ensureFonts) // load type without blocking the host page's first paint
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { mount(cfg) })
    } else {
      mount(cfg)
    }
  }

  // ── config + derived theme ─────────────────────────────────────────────────
  function currentScript() {
    if (document.currentScript) return document.currentScript
    var nodes = document.getElementsByTagName('script')
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].src && nodes[i].src.indexOf('nxflo-widget.js') !== -1) return nodes[i]
    }
    return null
  }

  function readConfig(script) {
    var d = script.dataset || {}
    var apiBase = (d.api || originOf(script.src) || '').replace(/\/+$/, '')
    var primary = (d.primaryColor || '#4f46e5').trim()
    var theme = d.theme === 'light' || d.theme === 'dark' ? d.theme : 'auto'
    return {
      client: String(d.client || '').trim(),
      apiBase: apiBase,
      title: d.title || 'Chat with us',
      greeting: d.greeting || 'Hey there 👋 Ask us anything — we usually reply in a couple of minutes.',
      position: d.position === 'left' ? 'left' : 'right',
      launcher: d.launcherText || '',
      calendly: d.calendlyUrl || '',
      // Booking (opt-in per tenant via data-booking). Windows are server-authoritative
      // (data-booking-windows, pipe-separated) — the booking route only accepts a
      // window from this exact set. Mode drives the form shape and must match the
      // tenant's server-side booking.mode ('onsite' = crew visits the customer).
      booking: d.booking === 'true' || d.booking === '1',
      bookingMode: d.bookingMode === 'onsite' ? 'onsite' : 'dropoff',
      bookingWindows: (d.bookingWindows || '').split('|').map(function (s) { return s.trim() }).filter(Boolean),
      bookingDays: Math.max(1, Math.min(60, parseInt(d.bookingDays || '14', 10) || 14)),
      bookingLocation: d.bookingLocation || '',
      bookingLabel: d.bookingLabel || (d.bookingMode === 'onsite' ? 'Book a free quote' : 'Book a drop-off'),
      theme: theme,
      color: palette(primary),
    }
  }

  function originOf(url) {
    try { return new URL(url, location.href).origin } catch (e) { return '' }
  }

  // Derive a full accent system from a single brand hex so the widget looks
  // cohesive with ANY client color the site passes.
  function palette(hex) {
    var p = hexToRgb(hex)
    var onPrimary = luminance(p) > 0.62 ? '#13203a' : '#ffffff'
    return {
      base: rgb(p),
      light: rgb(shade(p, 0.16)),
      dark: rgb(shade(p, -0.2)),
      onPrimary: onPrimary,
      ring: rgba(p, 0.4),
      soft: rgba(p, 0.12),
      glow: rgba(shade(p, -0.1), 0.45),
      grad: 'linear-gradient(135deg,' + rgb(shade(p, 0.14)) + ' 0%,' + rgb(p) + ' 52%,' + rgb(shade(p, -0.22)) + ' 100%)',
    }
  }

  function hexToRgb(hex) {
    var h = String(hex || '').trim().replace(/^#/, '')
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2]
    if (!/^[0-9a-f]{6}$/i.test(h)) return { r: 79, g: 70, b: 229 } // indigo fallback
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) }
  }
  function clamp(n) { return Math.max(0, Math.min(255, Math.round(n))) }
  function shade(c, amt) {
    var t = amt < 0 ? 0 : 255, p = Math.abs(amt)
    return { r: clamp((t - c.r) * p + c.r), g: clamp((t - c.g) * p + c.g), b: clamp((t - c.b) * p + c.b) }
  }
  function rgb(c) { return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')' }
  function rgba(c, a) { return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')' }
  function luminance(c) { return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 }

  function ensureFonts() {
    if (document.getElementById('nx-widget-fonts')) return
    var pre = document.createElement('link')
    pre.rel = 'preconnect'; pre.href = 'https://fonts.gstatic.com'; pre.crossOrigin = ''
    document.head.appendChild(pre)
    var link = document.createElement('link')
    link.id = 'nx-widget-fonts'
    link.rel = 'stylesheet'
    link.href = 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600..700&family=Hanken+Grotesk:wght@400;500;600&display=swap'
    document.head.appendChild(link)
  }

  function deferIdle(fn) {
    if (window.requestIdleCallback) window.requestIdleCallback(fn, { timeout: 1500 })
    else setTimeout(fn, 300)
  }

  // ── mount ───────────────────────────────────────────────────────────────────
  function mount(cfg) {
    var host = document.createElement('div')
    host.style.cssText = 'all:initial'
    document.body.appendChild(host)
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host

    var style = document.createElement('style')
    style.textContent = css(cfg)
    root.appendChild(style)

    var wrap = el('div', 'nx-wrap nx-' + cfg.position + ' nx-theme-' + cfg.theme)
    root.appendChild(wrap)

    var launcher = el('button', 'nx-launcher')
    launcher.type = 'button'
    launcher.setAttribute('aria-label', 'Open chat')
    launcher.innerHTML =
      (cfg.launcher ? '<span class="nx-launcher-text">' + esc(cfg.launcher) + '</span>' : '') +
      '<span class="nx-launcher-orb">' + chatIcon() + '</span>' +
      '<span class="nx-ping"></span>'
    wrap.appendChild(launcher)

    var initial = esc((cfg.title.trim()[0] || '✦').toUpperCase())
    // Booking is shown only when the tenant enabled it AND the server sent its window
    // set (the route validates against the same set). Copy + fields switch on mode:
    // 'onsite' collects a service address and a "what to quote" line; 'dropoff' keeps
    // the equipment-drop-off shape.
    var bookingOn = cfg.booking && cfg.bookingWindows.length > 0
    var onsite = cfg.bookingMode === 'onsite'
    var L = onsite
      ? { title: 'Book a free in-home quote', device: 'What would you like quoted? (e.g. tile removal, ~600 sq ft)', issue: 'Anything we should know? (rooms, access, timing)', dateLabel: 'Preferred date', windowLabel: 'Preferred time window', submit: 'Request my quote' }
      : { title: 'Book an equipment drop-off', device: 'What are you dropping off? (e.g. 2019 MacBook Pro)', issue: "What's going on with it?", dateLabel: 'Drop-off date', windowLabel: 'Drop-off time window', submit: 'Book it' }
    var bookingFormHtml = bookingOn
      ? '<form class="nx-booking" hidden>' +
          '<div class="nx-lead-title">' + esc(L.title) + '</div>' +
          '<input class="nx-in" name="name" type="text" placeholder="Name" autocomplete="name" />' +
          '<input class="nx-in" name="email" type="email" placeholder="Email" autocomplete="email" />' +
          '<input class="nx-in" name="phone" type="tel" placeholder="Phone (optional)" autocomplete="tel" />' +
          '<input class="nx-in" name="device" type="text" placeholder="' + esc(L.device) + '" />' +
          (onsite ? '<input class="nx-in" name="address" type="text" placeholder="Service address (street, city)" autocomplete="street-address" />' : '') +
          '<textarea class="nx-in" name="issue" rows="2" placeholder="' + esc(L.issue) + '"></textarea>' +
          '<input class="nx-in" name="dropoffDate" type="date" aria-label="' + esc(L.dateLabel) + '" />' +
          '<select class="nx-in" name="timeWindow" aria-label="' + esc(L.windowLabel) + '"></select>' +
          '<div class="nx-lead-actions">' +
            '<button class="nx-btn nx-btn-primary" type="submit">' + esc(L.submit) + '</button>' +
            '<button class="nx-btn nx-btn-ghost nx-booking-cancel" type="button">Back to chat</button>' +
          '</div>' +
        '</form>'
      : ''
    var bookingCtaHtml = bookingOn
      ? '<button class="nx-bookcta" type="button">' + calendarIcon() + esc(cfg.bookingLabel) + '</button>'
      : ''
    var panel = el('div', 'nx-panel')
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', cfg.title)
    panel.innerHTML =
      '<div class="nx-header">' +
        '<div class="nx-head-main">' +
          '<div class="nx-avatar">' + initial + '</div>' +
          '<div class="nx-head-text">' +
            '<div class="nx-title">' + esc(cfg.title) + '</div>' +
            '<div class="nx-status"><span class="nx-livedot"></span>Online · replies in minutes</div>' +
          '</div>' +
        '</div>' +
        '<button class="nx-close" type="button" aria-label="Close chat">' + closeIcon() + '</button>' +
      '</div>' +
      '<div class="nx-body" role="log" aria-live="polite"></div>' +
      '<form class="nx-lead" hidden>' +
        '<div class="nx-lead-title">Leave your details and we’ll reach out</div>' +
        '<input class="nx-in" name="name" type="text" placeholder="Name" autocomplete="name" />' +
        '<input class="nx-in" name="email" type="email" placeholder="Email" autocomplete="email" />' +
        '<input class="nx-in" name="phone" type="tel" placeholder="Phone (optional)" autocomplete="tel" />' +
        '<textarea class="nx-in" name="note" rows="2" placeholder="How can we help? (optional)"></textarea>' +
        '<div class="nx-lead-actions">' +
          '<button class="nx-btn nx-btn-primary" type="submit">Send</button>' +
          '<button class="nx-btn nx-btn-ghost nx-lead-cancel" type="button">Back to chat</button>' +
        '</div>' +
      '</form>' +
      bookingFormHtml +
      '<div class="nx-foot">' +
        '<form class="nx-composer">' +
          '<textarea class="nx-input" rows="1" placeholder="Type your message…" aria-label="Message"></textarea>' +
          '<button class="nx-send" type="submit" aria-label="Send">' + sendIcon() + '</button>' +
        '</form>' +
        '<div class="nx-foot-row">' +
          bookingCtaHtml +
          '<button class="nx-leadcta" type="button">' + phoneIcon() + 'Request a callback</button>' +
          '<a class="nx-brand" href="https://nxflo.io" target="_blank" rel="noopener">powered by nxflo</a>' +
        '</div>' +
      '</div>'
    wrap.appendChild(panel)

    wire({
      cfg: cfg,
      panel: panel,
      launcher: launcher,
      body: panel.querySelector('.nx-body'),
      composer: panel.querySelector('.nx-composer'),
      input: panel.querySelector('.nx-input'),
      foot: panel.querySelector('.nx-foot'),
      leadForm: panel.querySelector('.nx-lead'),
      leadCta: panel.querySelector('.nx-leadcta'),
      bookingForm: panel.querySelector('.nx-booking'),
      bookingCta: panel.querySelector('.nx-bookcta'),
      greeted: false,
      busy: false,
    })
  }

  function wire(ui) {
    var cfg = ui.cfg

    function open() {
      ui.launcher.classList.add('nx-gone')
      ui.panel.classList.add('nx-open')
      if (!ui.greeted) {
        ui.greeted = true
        setTimeout(function () { appendMsg(ui, 'bot', cfg.greeting) }, 220)
      }
      setTimeout(function () { ui.input.focus() }, 320)
    }
    function close() {
      ui.panel.classList.remove('nx-open')
      ui.launcher.classList.remove('nx-gone')
    }

    ui.launcher.addEventListener('click', open)
    ui.panel.querySelector('.nx-close').addEventListener('click', close)
    ui.panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') close() })

    ui.input.addEventListener('input', function () {
      ui.input.style.height = 'auto'
      ui.input.style.height = Math.min(ui.input.scrollHeight, 130) + 'px'
    })
    ui.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (ui.composer.requestSubmit) ui.composer.requestSubmit()
        else submitChat()
      }
    })
    ui.composer.addEventListener('submit', function (e) { e.preventDefault(); submitChat() })

    function submitChat() {
      var text = ui.input.value.trim()
      if (!text || ui.busy) return
      ui.input.value = ''
      ui.input.style.height = 'auto'
      sendChat(ui, text)
    }

    ui.leadCta.addEventListener('click', function () { showLead(ui, true) })
    ui.leadForm.querySelector('.nx-lead-cancel').addEventListener('click', function () { showLead(ui, false) })
    ui.leadForm.addEventListener('submit', function (e) { e.preventDefault(); submitLead(ui) })

    if (ui.bookingCta && ui.bookingForm) {
      ui.bookingCta.addEventListener('click', function () { showBooking(ui, true) })
      ui.bookingForm.querySelector('.nx-booking-cancel').addEventListener('click', function () { showBooking(ui, false) })
      ui.bookingForm.addEventListener('submit', function (e) { e.preventDefault(); submitBooking(ui) })
    }
  }

  function showLead(ui, on) {
    ui.leadForm.classList.toggle('nx-show', on)
    ui.foot.hidden = on
    if (on) setTimeout(function () { ui.leadForm.querySelector('input[name=name]').focus() }, 60)
  }

  function showBooking(ui, on) {
    ui.bookingForm.classList.toggle('nx-show', on)
    ui.foot.hidden = on
    if (!on) return
    var dateEl = ui.bookingForm.querySelector('input[name=dropoffDate]')
    var pad = function (n) { return (n < 10 ? '0' : '') + n }
    var iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) }
    var today = new Date()
    dateEl.min = iso(today)
    dateEl.max = iso(new Date(today.getTime() + ui.cfg.bookingDays * 86400000))
    var sel = ui.bookingForm.querySelector('select[name=timeWindow]')
    if (!sel.options.length) {
      ui.cfg.bookingWindows.forEach(function (w) {
        var o = document.createElement('option'); o.value = w; o.textContent = w; sel.appendChild(o)
      })
    }
    setTimeout(function () { ui.bookingForm.querySelector('input[name=name]').focus() }, 60)
  }

  // ── booking → /api/widget/booking → AI intake brief + client CRM ─────────────
  // Works for both modes: 'onsite' adds a required service address; the server is
  // authoritative on mode/windows, so this is UX + a fast first-pass validation.
  function submitBooking(ui) {
    var f = ui.bookingForm
    var onsite = ui.cfg.bookingMode === 'onsite'
    var submitLabel = onsite ? 'Request my quote' : 'Book it'
    var name = val(f, 'name'), email = val(f, 'email'), phone = val(f, 'phone')
    var device = val(f, 'device'), issue = val(f, 'issue'), address = val(f, 'address')
    var dropoffDate = val(f, 'dropoffDate'), timeWindow = val(f, 'timeWindow')
    if (!email && !phone) { flashForm(f, 'Add an email or phone so we can confirm.'); return }
    if (!device) { flashForm(f, onsite ? 'What would you like quoted?' : 'Which device are you dropping off?'); return }
    if (!issue) { flashForm(f, onsite ? 'Add a few details about the project.' : 'Tell us what’s going on with it.'); return }
    if (onsite && !address) { flashForm(f, 'Add the address we should visit.'); return }
    if (!dropoffDate) { flashForm(f, 'Pick a date.'); return }
    if (!timeWindow) { flashForm(f, 'Pick a time window.'); return }
    // Ad-click attribution from the host page (URL param first, then the cookies
    // gtag/Pixel drop). Forwarded to the server so the booking can be matched back
    // to the click for Google Ads / Meta conversion uploads.
    var gclid = urlParam('gclid') || gclFromCookie('_gcl_aw')
    var fbclid = urlParam('fbclid') || ''
    var gaClientId = gaClientIdFromCookie()
    var btn = f.querySelector('button[type=submit]')
    btn.disabled = true; btn.textContent = onsite ? 'Sending…' : 'Booking…'
    fetch(ui.cfg.apiBase + '/api/widget/booking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client: ui.cfg.client,
        name: name, email: email, phone: phone,
        device: device, issue: issue, address: address, mode: ui.cfg.bookingMode,
        dropoffDate: dropoffDate, timeWindow: timeWindow,
        source: 'website_booking_widget', landing_page: location.href,
        fbp: cookie('_fbp'), fbc: cookie('_fbc'),
        gclid: gclid, fbclid: fbclid, ga_client_id: gaClientId,
      }),
    })
      .then(parseJson)
      .then(function (res) {
        btn.disabled = false; btn.textContent = submitLabel
        if (res.ok && res.data && res.data.reply) {
          showBooking(ui, false)
          // Hand the host page a conversion signal. Tenants with GTM/gtag map
          // `nxflo_booking` to their own GA4 / Pixel / Google Ads conversion tags.
          // event_id is the SERVER's submission id so a browser-side Pixel/gtag
          // event dedups against the server-side CAPI event of the same id.
          try {
            window.dataLayer = window.dataLayer || []
            window.dataLayer.push({
              event: 'nxflo_booking',
              event_id: (res.data.eventId || ''),
              booking_mode: ui.cfg.bookingMode,
              lead_source: 'widget_booking',
              client: ui.cfg.client,
              // The Meta event name the GTM Pixel tag MUST use — it has to match the
              // server-side CAPI event (Schedule) AND share event_id above, or Meta
              // won't dedup the browser+server pair and counts the booking twice.
              meta_event: 'Schedule',
              // for Enhanced Conversions (GTM hashes these client-side)
              enhanced_conversion_data: { email: email, phone_number: phone },
            })
          } catch (e) {}
          appendMsg(ui, 'bot', res.data.reply)
        } else {
          flashForm(f, (res.data && res.data.error) || 'Could not book — please try again.')
        }
      })
      .catch(function () { btn.disabled = false; btn.textContent = submitLabel; flashForm(f, 'Network error — please try again.') })
  }

  // ── chat ──────────────────────────────────────────────────────────────────
  function sendChat(ui, text) {
    appendMsg(ui, 'user', text)
    ui.busy = true
    var typing = appendTyping(ui)
    fetch(ui.cfg.apiBase + '/api/widget/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: ui.cfg.client, message: text }),
    })
      .then(parseJson)
      .then(function (res) {
        typing.remove()
        ui.busy = false
        if (res.ok && res.data && res.data.reply) appendMsg(ui, 'bot', res.data.reply)
        else appendMsg(ui, 'bot', (res.data && res.data.error) || 'Sorry, I hit a snag. Please try again.')
      })
      .catch(function () {
        typing.remove(); ui.busy = false
        appendMsg(ui, 'bot', 'Network error — please try again.')
      })
  }

  // ── lead capture → /api/forms/lead → client CRM + Meta CAPI ─────────────────
  function submitLead(ui) {
    var f = ui.leadForm
    var name = val(f, 'name'), email = val(f, 'email'), phone = val(f, 'phone'), note = val(f, 'note')
    if (!email && !phone) { flash(ui, 'Please add an email or phone so we can reach you.'); return }
    var btn = f.querySelector('button[type=submit]')
    btn.disabled = true; btn.textContent = 'Sending…'
    fetch(ui.cfg.apiBase + '/api/forms/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client: ui.cfg.client,
        name: name, email: email, phone: phone, situation: note,
        source: 'website_chat_widget',
        landing_page: location.href,
        fbp: cookie('_fbp'), fbc: cookie('_fbc'),
      }),
    })
      .then(parseJson)
      .then(function (res) {
        btn.disabled = false; btn.textContent = 'Send'
        if (res.ok && !(res.data && res.data.error)) {
          showLead(ui, false)
          appendMsg(ui, 'bot', 'Thanks' + (name ? ', ' + esc(name.split(/\s+/)[0]) : '') + '! We’ll be in touch shortly. 🎉')
          if (ui.cfg.calendly) {
            appendMsg(ui, 'bot', 'Prefer to pick a time? <a href="' + esc(ui.cfg.calendly) + '" target="_blank" rel="noopener">Book a slot →</a>')
          }
        } else {
          flash(ui, (res.data && res.data.error) || 'Could not send — please try again.')
        }
      })
      .catch(function () { btn.disabled = false; btn.textContent = 'Send'; flash(ui, 'Network error — please try again.') })
  }

  // ── DOM helpers ─────────────────────────────────────────────────────────────
  function appendMsg(ui, who, html) {
    var row = el('div', 'nx-msg nx-' + who)
    var bubble = el('div', 'nx-bubble')
    bubble.innerHTML = who === 'user' ? esc(html) : linkify(html)
    row.appendChild(bubble)
    ui.body.appendChild(row)
    scrollDown(ui)
    return row
  }
  function appendTyping(ui) {
    var row = el('div', 'nx-msg nx-bot')
    row.innerHTML = '<div class="nx-bubble nx-typing"><span></span><span></span><span></span></div>'
    ui.body.appendChild(row); scrollDown(ui)
    return row
  }
  function flash(ui, text) { flashForm(ui.leadForm, text) }
  function flashForm(form, text) {
    var n = form.querySelector('.nx-flash')
    if (!n) { n = el('div', 'nx-flash'); form.insertBefore(n, form.children[1]) }
    n.textContent = text
  }
  function scrollDown(ui) { ui.body.scrollTop = ui.body.scrollHeight }
  function el(tag, cls) { var n = document.createElement(tag); if (cls) n.className = cls; return n }
  function val(form, name) { var n = form.querySelector('[name=' + name + ']'); return n ? n.value.trim() : '' }

  function parseJson(r) {
    return r.json().then(
      function (d) { return { ok: r.ok, data: d } },
      function () { return { ok: r.ok, data: {} } }
    )
  }
  function cookie(name) {
    var re = COOKIE_RE[name] ||
      (COOKIE_RE[name] = new RegExp('(?:^|; )' + name.replace(/([.$?*|{}()[\]\\/+^])/g, '\\$1') + '=([^;]*)'))
    var m = document.cookie.match(re)
    return m ? decodeURIComponent(m[1]) : ''
  }
  function urlParam(name) {
    try { return new URLSearchParams(location.search).get(name) || '' } catch (e) { return '' }
  }
  // _gcl_aw / _gcl_dc cookies look like "GCL.<timestamp>.<id>" — the click id is the last dotted segment.
  function gclFromCookie(name) {
    var v = cookie(name); if (!v) return ''
    var parts = v.split('.'); return parts.length ? parts[parts.length - 1] : ''
  }
  // _ga cookie looks like "GA1.1.<client_id_a>.<client_id_b>"; GA4 client_id is the last two segments joined.
  function gaClientIdFromCookie() {
    var v = cookie('_ga'); if (!v) return ''
    var p = v.split('.'); return p.length >= 4 ? p[p.length - 2] + '.' + p[p.length - 1] : ''
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }
  // Render assistant text as a SAFE markdown-lite subset: escape ALL HTML first
  // (we never trust raw HTML from the model), then layer on links, "- "/"* "
  // bullets, **bold**, and *italic*. The model naturally replies in markdown, so
  // without this the raw ** and leading - characters leak into the chat bubble.
  // Order matters: links first; bullets before bold/italic so a leading "*"
  // bullet is consumed before the bold/italic passes; bold (**) before italic (*).
  function linkify(s) {
    return esc(s)
      .replace(/(https?:\/\/[^\s<]+)/g, function (u) { return '<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>' })
      .replace(/^[ \t]*[-*]\s+/gm, '• ')
      .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+?)\*/g, '$1<em>$2</em>')
      .replace(/\n/g, '<br>')
  }

  function chatIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3C7 3 3 6.6 3 11c0 2.5 1.3 4.7 3.4 6.1-.2 1-.7 2.2-1.6 3.1 1.6-.1 3.2-.6 4.5-1.5.8.2 1.7.3 2.7.3 5 0 9-3.6 9-8s-4-8-9-8z" fill="currentColor"/></svg>'
  }
  function sendIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12l16-7-7 16-2.2-6.3L4 12z" fill="currentColor"/></svg>'
  }
  function closeIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  }
  function phoneIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" class="nx-cta-ic"><path d="M6.6 10.8a13 13 0 006.6 6.6l2.2-2.2a1 1 0 011-.24 11 11 0 003.5.56 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1 11 11 0 00.56 3.5 1 1 0 01-.24 1l-2.2 2.3z" fill="currentColor"/></svg>'
  }
  function calendarIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" class="nx-cta-ic"><path d="M7 3v3M17 3v3M4 8h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  }

  // ── styles (scoped inside the shadow root) ───────────────────────────────────
  function css(cfg) {
    var c = cfg.color
    var side = cfg.position === 'left' ? 'left' : 'right'
    var display = '"Bricolage Grotesque",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
    var body = '"Hanken Grotesk",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
    // Light surfaces by default; dark overrides applied when theme=dark, or when
    // theme=auto and the OS prefers dark.
    var darkVars =
      '--nx-surface:#16181d;--nx-surface-2:#1d2027;--nx-bot:#23262e;--nx-bot-bd:rgba(255,255,255,.07);' +
      '--nx-text:#eef0f4;--nx-text-soft:#9aa1ad;--nx-line:rgba(255,255,255,.08);--nx-in:#1d2027;--nx-in-bd:rgba(255,255,255,.12);--nx-glass:rgba(22,24,29,.82);'
    var lightVars =
      '--nx-surface:#ffffff;--nx-surface-2:#f6f7f9;--nx-bot:#ffffff;--nx-bot-bd:rgba(16,20,32,.08);' +
      '--nx-text:#161a23;--nx-text-soft:#6b7280;--nx-line:rgba(16,20,32,.07);--nx-in:#ffffff;--nx-in-bd:rgba(16,20,32,.14);--nx-glass:rgba(255,255,255,.78);'
    var noise = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.5'/%3E%3C/svg%3E\")"

    return [
      ':host,*{box-sizing:border-box}',
      '.nx-wrap{position:fixed;bottom:24px;' + side + ':24px;z-index:2147483000;font-family:' + body + ';' +
        '--nx-primary:' + c.base + ';--nx-grad:' + c.grad + ';--nx-on:' + c.onPrimary + ';--nx-ring:' + c.ring + ';--nx-soft:' + c.soft + ';--nx-glow:' + c.glow + ';' + lightVars + '}',
      cfg.theme === 'dark' ? '.nx-theme-dark{' + darkVars + '}' : '',
      cfg.theme === 'auto' ? '@media (prefers-color-scheme:dark){.nx-theme-auto{' + darkVars + '}}' : '',

      // Launcher
      '.nx-launcher{display:flex;align-items:center;gap:10px;border:0;cursor:pointer;background:transparent;padding:0;' +
        (side === 'left' ? 'flex-direction:row-reverse;' : '') + 'animation:nxFloat 5s ease-in-out infinite;transition:transform .25s cubic-bezier(.34,1.56,.64,1),opacity .2s}',
      '.nx-launcher-orb{position:relative;width:60px;height:60px;border-radius:50%;background:var(--nx-grad);color:var(--nx-on);display:flex;align-items:center;justify-content:center;' +
        'box-shadow:0 10px 24px -6px var(--nx-glow),0 4px 10px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.25)}',
      '.nx-launcher-orb svg{width:28px;height:28px}',
      '.nx-launcher-text{background:var(--nx-surface);color:var(--nx-text);font-size:13.5px;font-weight:600;padding:9px 14px;border-radius:12px;box-shadow:0 6px 18px rgba(0,0,0,.14);white-space:nowrap}',
      '.nx-launcher:hover{transform:translateY(-3px)}',
      '.nx-launcher:active{transform:translateY(-1px) scale(.97)}',
      '.nx-gone{opacity:0;transform:scale(.4);pointer-events:none}',
      '.nx-ping{position:absolute;top:-2px;' + (side === 'left' ? 'left:-2px;' : 'right:-2px;') + 'width:14px;height:14px;border-radius:50%;background:#ff5d5d;box-shadow:0 0 0 2px var(--nx-surface)}',
      '.nx-ping::after{content:"";position:absolute;inset:0;border-radius:50%;background:#ff5d5d;animation:nxPing 2s ease-out infinite}',

      // Panel
      '.nx-panel{position:absolute;bottom:0;' + side + ':0;width:380px;max-width:calc(100vw - 32px);height:600px;max-height:calc(100vh - 130px);' +
        'background:var(--nx-glass);backdrop-filter:blur(20px) saturate(1.4);-webkit-backdrop-filter:blur(20px) saturate(1.4);' +
        'border:1px solid var(--nx-line);border-radius:22px;overflow:hidden;display:none;flex-direction:column;transform-origin:' + side + ' bottom;' +
        'box-shadow:0 32px 70px -18px rgba(10,12,20,.5),0 12px 28px -12px rgba(10,12,20,.35);opacity:0;transform:translateY(16px) scale(.92)}',
      '.nx-panel.nx-open{display:flex;animation:nxIn .46s cubic-bezier(.16,1,.3,1) forwards}',

      // Header
      '.nx-header{position:relative;background:var(--nx-grad);color:var(--nx-on);padding:17px 18px;display:flex;align-items:center;justify-content:space-between;overflow:hidden}',
      '.nx-header::before{content:"";position:absolute;inset:0;background-image:' + noise + ';opacity:.5;mix-blend-mode:overlay;pointer-events:none}',
      '.nx-header::after{content:"";position:absolute;right:-40px;top:-60px;width:160px;height:160px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.22),transparent 70%);pointer-events:none}',
      '.nx-head-main{display:flex;align-items:center;gap:12px;position:relative}',
      '.nx-avatar{width:42px;height:42px;border-radius:13px;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.28);display:flex;align-items:center;justify-content:center;font-family:' + display + ';font-weight:700;font-size:19px;backdrop-filter:blur(4px)}',
      '.nx-title{font-family:' + display + ';font-weight:700;font-size:17px;letter-spacing:-.01em;line-height:1.1}',
      '.nx-status{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.9;margin-top:3px;font-weight:500}',
      '.nx-livedot{width:7px;height:7px;border-radius:50%;background:#7CFFB2;box-shadow:0 0 0 3px rgba(124,255,178,.25);animation:nxPulse 2.4s ease-in-out infinite}',
      '.nx-close{position:relative;background:rgba(255,255,255,.12);border:0;color:var(--nx-on);width:32px;height:32px;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,transform .15s}',
      '.nx-close svg{width:18px;height:18px}.nx-close:hover{background:rgba(255,255,255,.24);transform:rotate(90deg)}',

      // Body
      '.nx-body{flex:1;overflow-y:auto;padding:18px 16px;background:var(--nx-surface-2);display:flex;flex-direction:column;gap:11px;scroll-behavior:smooth}',
      '.nx-body::-webkit-scrollbar{width:7px}.nx-body::-webkit-scrollbar-thumb{background:var(--nx-in-bd);border-radius:7px}',
      '.nx-msg{display:flex;animation:nxRise .34s cubic-bezier(.16,1,.3,1) both}',
      '.nx-msg.nx-user{justify-content:flex-end}',
      '.nx-bubble{max-width:82%;padding:11px 14px;border-radius:17px;font-size:14.5px;line-height:1.5;word-wrap:break-word;letter-spacing:-.005em}',
      '.nx-bot .nx-bubble{background:var(--nx-bot);color:var(--nx-text);border:1px solid var(--nx-bot-bd);border-bottom-left-radius:6px;box-shadow:0 2px 8px rgba(10,12,20,.05)}',
      '.nx-user .nx-bubble{background:var(--nx-grad);color:var(--nx-on);border-bottom-right-radius:6px;box-shadow:0 6px 16px -6px var(--nx-glow)}',
      '.nx-bubble a{color:inherit;font-weight:600;text-decoration:underline;text-underline-offset:2px}',
      '.nx-typing{display:flex;gap:5px;align-items:center;padding:14px}',
      '.nx-typing span{width:7px;height:7px;border-radius:50%;background:var(--nx-text-soft);opacity:.5;animation:nxBlink 1.2s infinite}',
      '.nx-typing span:nth-child(2){animation-delay:.18s}.nx-typing span:nth-child(3){animation-delay:.36s}',

      // Foot / composer
      '.nx-foot{background:var(--nx-surface);border-top:1px solid var(--nx-line)}',
      '.nx-composer{display:flex;align-items:flex-end;gap:9px;padding:12px 12px 8px}',
      '.nx-input{flex:1;resize:none;border:1px solid var(--nx-in-bd);border-radius:14px;padding:11px 14px;font-size:14.5px;font-family:inherit;background:var(--nx-in);color:var(--nx-text);max-height:130px;outline:none;transition:border-color .15s,box-shadow .15s}',
      '.nx-input::placeholder{color:var(--nx-text-soft)}',
      '.nx-input:focus{border-color:var(--nx-primary);box-shadow:0 0 0 4px var(--nx-soft)}',
      '.nx-send{flex:0 0 auto;border:0;cursor:pointer;background:var(--nx-grad);color:var(--nx-on);width:44px;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 16px -6px var(--nx-glow);transition:transform .15s,filter .15s}',
      '.nx-send svg{width:20px;height:20px}.nx-send:hover{transform:translateY(-1px);filter:brightness(1.06)}.nx-send:active{transform:scale(.92)}',
      '.nx-foot-row{display:flex;align-items:center;justify-content:space-between;padding:0 14px 10px}',
      '.nx-leadcta{display:flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--nx-text-soft);font-size:12.5px;font-weight:600;cursor:pointer;font-family:inherit;padding:0;transition:color .15s}',
      '.nx-cta-ic{width:14px;height:14px}.nx-leadcta:hover{color:var(--nx-primary)}',
      '.nx-brand{color:var(--nx-text-soft);opacity:.6;font-size:11px;text-decoration:none;letter-spacing:.02em}.nx-brand:hover{opacity:1;color:var(--nx-primary)}',

      // Lead form
      '.nx-lead{padding:16px;background:var(--nx-surface);display:none;flex-direction:column;gap:9px;animation:nxRise .3s ease both}',
      '.nx-lead.nx-show{display:flex}',
      '.nx-booking{padding:16px;background:var(--nx-surface);display:none;flex-direction:column;gap:9px;animation:nxRise .3s ease both}',
      '.nx-booking.nx-show{display:flex}',
      'select.nx-in{appearance:none;-webkit-appearance:none;cursor:pointer}',
      '.nx-bookcta{display:flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--nx-text-soft);font-size:12.5px;font-weight:600;cursor:pointer;font-family:inherit;padding:0;transition:color .15s}',
      '.nx-bookcta:hover{color:var(--nx-primary)}',
      '.nx-lead-title{font-family:' + display + ';font-weight:700;font-size:15px;color:var(--nx-text)}',
      '.nx-flash{font-size:12.5px;color:#e05260;background:rgba(224,82,96,.1);border-radius:9px;padding:7px 10px}',
      '.nx-in{border:1px solid var(--nx-in-bd);border-radius:11px;padding:10px 13px;font-size:14.5px;font-family:inherit;background:var(--nx-in);color:var(--nx-text);outline:none;transition:border-color .15s,box-shadow .15s}',
      '.nx-in::placeholder{color:var(--nx-text-soft)}',
      '.nx-in:focus{border-color:var(--nx-primary);box-shadow:0 0 0 4px var(--nx-soft)}',
      'textarea.nx-in{resize:vertical;min-height:46px}',
      '.nx-lead-actions{display:flex;gap:9px;margin-top:3px}',
      '.nx-btn{border-radius:11px;padding:10px 16px;font-size:14px;font-weight:600;cursor:pointer;border:1px solid transparent;font-family:inherit;transition:transform .12s,filter .15s}',
      '.nx-btn-primary{background:var(--nx-grad);color:var(--nx-on);box-shadow:0 6px 16px -6px var(--nx-glow)}',
      '.nx-btn-primary:hover{filter:brightness(1.06);transform:translateY(-1px)}.nx-btn-primary:disabled{opacity:.6;cursor:default}',
      '.nx-btn-ghost{background:transparent;color:var(--nx-text-soft);border-color:var(--nx-in-bd)}.nx-btn-ghost:hover{color:var(--nx-text)}',

      // Keyframes
      '@keyframes nxIn{0%{opacity:0;transform:translateY(16px) scale(.92)}100%{opacity:1;transform:translateY(0) scale(1)}}',
      '@keyframes nxRise{0%{opacity:0;transform:translateY(8px)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes nxFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}',
      '@keyframes nxPing{0%{transform:scale(1);opacity:.7}80%,100%{transform:scale(2.4);opacity:0}}',
      '@keyframes nxPulse{0%,100%{opacity:1}50%{opacity:.45}}',
      '@keyframes nxBlink{0%,60%,100%{opacity:.35;transform:translateY(0)}30%{opacity:1;transform:translateY(-3px)}}',

      '@media (max-width:480px){.nx-panel{width:calc(100vw - 24px);height:calc(100vh - 104px)}.nx-wrap{bottom:18px;' + side + ':18px}}',
      '@media (prefers-reduced-motion:reduce){.nx-launcher,.nx-msg,.nx-panel.nx-open,.nx-ping::after,.nx-livedot{animation:none!important}.nx-panel.nx-open{opacity:1;transform:none}*{transition-duration:.01ms!important}}',
    ].join('')
  }
})()
