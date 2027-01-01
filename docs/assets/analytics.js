/* Visit and click counts with Umami (no cookies). */
(function () {
  var s = document.createElement('script');
  s.defer = true;
  s.src = 'https://cloud.umami.is/script.js';
  s.setAttribute('data-website-id', 'b879a2cd-f1c0-4a4d-b46c-7254f26ac4a5');
  s.setAttribute('data-domains', 'healthstewardai.com,www.healthstewardai.com');
  s.setAttribute('data-do-not-track', 'true');
  document.head.appendChild(s);

  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href]');
    if (!a || !window.umami) return;
    var href = a.getAttribute('href');
    var to = /ekavyahealth\.com/.test(href) ? 'ekavya' : /github\.com/.test(href) ? 'github' : /^mailto:/.test(href) ? 'contact' : null;
    if (to) window.umami.track('link', { to: to });
  });
})();
