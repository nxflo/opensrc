// NXFLO Data Layer — first-party dataLayer events for the app UI
window.dataLayer = window.dataLayer || [];

// ── UTM Capture ──────────────────────────────────────────────────────
(function() {
  var params = new URLSearchParams(window.location.search);
  var source = params.get('utm_source');
  if (source) {
    window.dataLayer.push({
      event: 'utm_captured',
      utmSource: source,
      utmMedium: params.get('utm_medium') || '',
      utmCampaign: params.get('utm_campaign') || '',
      utmContent: params.get('utm_content') || '',
      utmTerm: params.get('utm_term') || '',
      gclid: params.get('gclid') || '',
      fbclid: params.get('fbclid') || ''
    });
  }
})();

// ── Outbound Clicks ──────────────────────────────────────────────────
document.addEventListener('click', function(e) {
  var link = e.target.closest('a');
  if (!link) return;
  var href = link.href || '';
  if (href && link.hostname !== window.location.hostname) {
    window.dataLayer.push({
      event: 'outbound_click',
      url: href,
      clickText: (link.textContent || '').trim().slice(0, 100)
    });
  }
});

// ── Time on Page ─────────────────────────────────────────────────────
[30, 60, 120].forEach(function(s) {
  setTimeout(function() {
    window.dataLayer.push({ event: 'time_on_page_' + s, seconds: s });
  }, s * 1000);
});
