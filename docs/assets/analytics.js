/* Visit and action counts with Umami (no cookies). Never send an email address or an answer. */
(function () {
  // How this visit started: another site's host name or a link tag. Kept for this tab only and
  // sent with a signup. Full addresses are never kept.
  var arrival = null;
  try { arrival = JSON.parse(sessionStorage.getItem('hs-arrival')); } catch (e) {}
  if (!arrival) {
    arrival = {};
    var query = new URLSearchParams(location.search);
    var tag = query.get('utm_source') || query.get('ref');
    if (tag && /^[A-Za-z0-9_.-]{1,60}$/.test(tag)) arrival.source = tag;
    try {
      var host = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (host && host !== location.hostname.replace(/^www\./, '')) arrival.referrer = host;
    } catch (e) {}
    if (arrival.source || arrival.referrer) {
      try { sessionStorage.setItem('hs-arrival', JSON.stringify(arrival)); } catch (e) {}
    }
  }
  window.hsArrival = arrival;

  var SITE_ID = 'b879a2cd-f1c0-4a4d-b46c-7254f26ac4a5'; // website ID from the Umami dashboard; nothing is loaded or sent while empty

  window.hsTrack = function (name, data) { if (window.umami) window.umami.track(name, data); };

  if (SITE_ID) {
    var s = document.createElement('script');
    s.defer = true;
    s.src = 'https://cloud.umami.is/script.js';
    s.setAttribute('data-website-id', SITE_ID);
    s.setAttribute('data-domains', 'healthstewardai.com,www.healthstewardai.com');
    s.setAttribute('data-do-not-track', 'true');
    document.head.appendChild(s);
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('a[href], .playpause, .ftabs [role=tab]');
    if (!t) return;
    if (t.matches('.ftabs [role=tab]')) { window.hsTrack('feature-tab', { feature: t.getAttribute('aria-controls') }); return; }
    if (t.matches('.playpause')) {
      window.hsTrack('clip-button', { feature: t.closest('.feature').id, action: t.textContent });
      return;
    }
    var href = t.getAttribute('href');
    var to = /^mailto:/.test(href) ? 'contact' : /github\.com/.test(href) ? 'github' : /linkedin\.com/.test(href) ? 'linkedin'
      : /open-source/.test(href) ? 'open-source' : /#waitlist$/.test(href) ? 'join' : null;
    if (to) window.hsTrack('link', { to: to });
  });

  Array.prototype.forEach.call(document.querySelectorAll('.faq details'), function (d) {
    d.addEventListener('toggle', function () {
      var question = d.querySelector('summary [data-for=me]') || d.querySelector('summary');
      if (d.open) window.hsTrack('faq-open', { question: question.textContent });
    });
  });

  var story = document.querySelector('.more-story');
  if (story) story.addEventListener('toggle', function () { if (story.open) window.hsTrack('story-open'); });

  // how far down the page people get, counted once per visit to the page
  if ('IntersectionObserver' in window) {
    var seen = new IntersectionObserver(function (list) {
      list.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        seen.unobserve(entry.target);
        window.hsTrack('section-seen', { section: entry.target.id });
      });
    }, { rootMargin: '0px 0px -40% 0px' });
    ['load', 'how', 'story', 'faq', 'waitlist'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) seen.observe(el);
    });
  }
})();
