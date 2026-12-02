/* Signup forms and the optional questions. */
(function () {
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var API = local ? 'http://localhost:8787' : 'https://waitlist.healthstewardai.com';
  var SIGNUP_VERSION = '2026-11-28-v2';
  var ANSWERS_VERSION = 'answers-2026-11-28-v1';
  var HELP = ' Please try again, or email contact@healthstewardai.com.';

  var root = document.documentElement;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var track = function (name, data) { if (window.hsTrack) window.hsTrack(name, data); };

  function post(path, data) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok || !j.ok) throw new Error(j.error || 'server_error');
          return j;
        });
      });
  }

  // aria-disabled rather than disabled, so keyboard focus stays on the button while sending
  function busy(button, on, text) {
    if (on) { button.dataset.label = button.textContent; button.textContent = text; button.setAttribute('aria-disabled', 'true'); }
    else { button.textContent = button.dataset.label; button.removeAttribute('aria-disabled'); }
  }

  var dlg = $('#more'), survey = $('#survey'), surveyError = $('#survey-err'), opener, token = '';

  var heading = $('#more-h'), note = $('#more-note');
  var asNew = { heading: heading.textContent, note: note.innerHTML };

  function openQuestions(already) {
    survey.reset();
    heading.textContent = already ? 'You’re already on the waitlist.' : asNew.heading;
    if (already) note.textContent = 'No need to sign up again. If you haven’t answered these optional questions, you can now. We keep only your first answers.';
    else note.innerHTML = asNew.note;
    $('#q').hidden = false; $('#done').hidden = true; surveyError.hidden = true;
    var preselect = root.dataset.who && $('[name=profile][value=' + root.dataset.who + ']');
    if (preselect) preselect.checked = true;
    $('#ok').removeAttribute('aria-invalid'); $('#ok').removeAttribute('aria-describedby');
    dlg.setAttribute('aria-labelledby', 'more-h');
    dlg.showModal();
    $('#more-h').focus();
  }

  $$('form.signup').forEach(function (form, n) {
    var sending = false;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (sending) return;
      var email = form.querySelector('input[type=email]'), age = form.querySelector('[name=adult]');
      var button = form.querySelector('button'), old = form.querySelector('.err');
      if (old) old.remove();
      [email, age].forEach(function (x) { x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
      function fail(field, message) {
        var p = document.createElement('p');
        p.className = 'err'; p.setAttribute('role', 'alert'); p.textContent = message; p.id = 'signup-err-' + n;
        // beside the field it is about, otherwise just above the button
        if (field) {
          var anchor = field === age ? age.closest('label') : field;
          anchor.insertAdjacentElement('afterend', p);
          field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', p.id); field.focus();
          field.addEventListener(field === age ? 'change' : 'input', function clear() {
            field.removeEventListener(field === age ? 'change' : 'input', clear);
            p.remove(); field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby');
          });
        } else form.insertBefore(p, button);
        p.scrollIntoView({ block: 'nearest' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { fail(email, 'Please enter a valid email address.'); return; }
      if (!age.checked) { fail(age, 'Please confirm you’re 18 or older and get or manage healthcare in the US.'); return; }

      sending = true; busy(button, true, 'Joining…');
      var done = function () { sending = false; busy(button, false); };
      var arrival = window.hsArrival || {};
      post('/join', {
        email: email.value.trim(), consent_version: SIGNUP_VERSION, adult: true, in_us: true,
        referrer: arrival.referrer, source: arrival.source, form: form.dataset.placement,
        website: form.elements.website.value
      })
        .then(function (j) {
          done(); token = j.token || ''; opener = button; form.reset();
          track(j.already ? 'signup-again' : 'signup', { placement: form.dataset.placement });
          openQuestions(j.already);
        }, function (err) {
          done();
          track('signup-error', { reason: err.message });
          if (err.message === 'invalid_email') fail(email, 'Please enter a valid email address.');
          else if (err.message === 'rate_limited') fail(null, 'Too many tries. Please wait a few minutes and try again.');
          else fail(null, 'We couldn’t reach the waitlist.' + HELP);
        });
    });
  });

  function showDone() {
    $('#q').hidden = true; $('#done').hidden = false;
    dlg.setAttribute('aria-labelledby', 'done-h');
    $('#done-h').focus();
  }

  function surveyFail(message) { surveyError.textContent = message; surveyError.hidden = false; }

  survey.addEventListener('change', function (e) {
    if (e.target.id === 'ok' && e.target.checked) { surveyError.hidden = true; e.target.removeAttribute('aria-invalid'); }
  });

  var sendingAnswers = false;
  survey.addEventListener('submit', function (e) {
    e.preventDefault();
    if (sendingAnswers) return;
    var ok = $('#ok');
    if (!ok.checked) {
      surveyFail('Please tick the box to send your answers, or choose “No thanks, I’m done”.');
      ok.setAttribute('aria-invalid', 'true'); ok.setAttribute('aria-describedby', 'survey-err'); ok.focus();
      return;
    }
    var picked = new FormData(survey);
    var answers = {
      role: picked.get('profile'), doctors: picked.get('doctors'), systems: picked.get('systems'),
      plan: picked.get('plan'), early: picked.get('early')
    };
    if (!Object.keys(answers).some(function (k) { return answers[k]; })) { showDone(); return; }
    answers.token = token; answers.consent = true; answers.consent_version = ANSWERS_VERSION;

    var button = survey.querySelector('#q .btn');
    sendingAnswers = true; surveyError.hidden = true; busy(button, true, 'Sending…');
    var done = function () { sendingAnswers = false; busy(button, false); };
    post('/answers', answers).then(function () {
      done(); track('questions-sent'); showDone();
    }, function (err) {
      done(); track('questions-error', { reason: err.message });
      if (err.message === 'expired') surveyFail('This form timed out. You’re still on the list. To send answers, close this and join again with the same email.');
      else surveyFail('We couldn’t save your answers. You’re still on the list.' + HELP);
    });
  });

  dlg.addEventListener('close', function () {
    if (!$('#q').hidden) track('questions-skipped');
    if (opener) opener.focus({ preventScroll: true });
  });
  $$('[data-close]').forEach(function (b) { b.onclick = function () { dlg.close(); }; });
  $('#copy').onclick = function () {
    var b = this;
    track('share-copy');
    (navigator.clipboard ? navigator.clipboard.writeText('https://healthstewardai.com/?ref=friend') : Promise.reject())
      .then(function () { b.textContent = 'Copied'; }, function () { b.textContent = 'https://healthstewardai.com'; });
  };
})();
