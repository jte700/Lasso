/* /account/: sign in, make an account, confirm it, reset a password, and the account itself
   (name, where it is signed in, password, deletion). When Lasso on a computer opens this page
   to sign in (client_id, redirect_uri, code_challenge and state in the address), the person
   signs in here and is asked whether to let that app in; the site then sends the browser back
   to the app's own loopback address with a one-time code. Routes: lib/accounts/handlers.mjs. */
(function () {
  'use strict';
  var root = document.querySelector('.acct');
  if (!root) return;

  var CLIENTS = { 'lasso-mac': 'Lasso for Mac', 'lasso-windows': 'Lasso for Windows', 'lasso-cli': 'The lasso command' };
  var LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{2,5}\/account\/callback$/;
  var MESSAGES = {
    bad_email: 'Enter a whole email address.',
    short_password: 'Use at least 8 characters.',
    long_password: 'Use at most 200 characters.',
    wrong_credentials: 'That email and password do not match an account.',
    too_many_attempts: 'Too many tries for this address. Wait 15 minutes and try again.',
    rate_limited: 'Too many tries. Wait a few minutes and try again.',
    bad_code: 'That code is not right. Check the latest email from us.',
    expired: 'That code has run out. Send yourself a new one.',
    signed_out: 'You were signed out. Sign in again.',
    email_not_configured: 'Accounts are not open yet. Try again soon.',
    not_configured: 'Accounts are not open yet. Try again soon.',
    bad_redirect: 'The app asked to come back somewhere it should not. Start again from Lasso.',
    bad_challenge: 'This sign-in link is incomplete. Start again from Lasso.',
    bad_state: 'This sign-in link is incomplete. Start again from Lasso.',
    unknown_client: 'This app is not one of Lasso’s. Start again from Lasso.',
    offline: 'Cannot reach mylasso.ca. Check your connection and try again.',
    unavailable: 'Something went wrong on our side. Try again in a moment.'
  };

  var query = new URLSearchParams(location.search);
  var app = (function () {
    var client = query.get('client_id'), redirect = query.get('redirect_uri') || '';
    if (!Object.prototype.hasOwnProperty.call(CLIENTS, client) || !LOOPBACK.test(redirect)) return null;
    return {
      name: CLIENTS[client], clientId: client, redirectUri: redirect, state: query.get('state') || '',
      codeChallenge: query.get('code_challenge') || '', codeChallengeMethod: query.get('code_challenge_method') || ''
    };
  })();
  var user = null, email = '';

  function call(method, route, body) {
    var init = { method: method, credentials: 'same-origin', headers: {} };
    if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch('/api/account/' + route, init).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return { ok: response.ok, status: response.status, data: data };
      });
    }, function () { return { ok: false, status: 0, data: { error: 'offline' } }; });
  }

  function $(selector, scope) { return (scope || root).querySelector(selector); }
  function all(selector, scope) { return Array.prototype.slice.call((scope || root).querySelectorAll(selector)); }

  function fill() {
    all('[data-email]').forEach(function (el) { el.textContent = (user && user.email) || email; });
    all('[data-app]').forEach(function (el) { el.textContent = app ? app.name : 'Lasso'; });
    all('[data-name]').forEach(function (el) { el.textContent = (user && (user.name || user.email)) || ''; });
    var name = $('#ac-name');
    if (name && user && document.activeElement !== name) name.value = user.name || '';
    all('input[name=email]').forEach(function (el) { if (!el.value && email) el.value = email; });
  }

  function headline(view) {
    var title = document.getElementById('acct-title'), lead = document.getElementById('acct-lead');
    if (app && view !== 'account') {
      title.textContent = 'Sign in to ' + app.name;
      lead.textContent = 'Sign in here and ' + app.name + ' on your computer is signed in too. Your files never come here.';
    } else if (view === 'account') {
      title.textContent = 'Your Lasso account';
      lead.textContent = 'Where you are signed in, your password, and your account itself.';
    }
  }

  function show(view, message) {
    all('[data-view]').forEach(function (el) { el.hidden = el.dataset.view !== view; });
    fill();
    headline(view);
    var card = $('[data-view="' + view + '"]');
    all('.acct-error', card).forEach(function (p) { p.hidden = true; });
    if (message) problem(card, message);
    var first = card && $('input:not([type=hidden])', card);
    if (first && !first.value) first.focus({ preventScroll: true });
  }

  function problem(scope, code, plain) {
    var p = $('.acct-error', scope);
    if (!p) return;
    p.textContent = plain ? code : (MESSAGES[code] || MESSAGES.unavailable);
    p.hidden = !code;
  }

  function busy(form, work) {
    var buttons = all('button', form);
    buttons.forEach(function (b) { b.disabled = true; });
    problem(form, '');
    return Promise.resolve(work()).then(function () { buttons.forEach(function (b) { b.disabled = false; }); });
  }

  function ago(iso) {
    var minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 2) return 'active now';
    if (minutes < 60) return 'active ' + minutes + ' minutes ago';
    var hours = Math.round(minutes / 60);
    if (hours < 24) return 'active ' + hours + (hours === 1 ? ' hour ago' : ' hours ago');
    var days = Math.round(hours / 24);
    return 'active ' + days + (days === 1 ? ' day ago' : ' days ago');
  }

  function loadSessions() {
    return call('GET', 'sessions').then(function (r) {
      var list = $('[data-sessions]');
      list.textContent = '';
      ((r.data && r.data.sessions) || []).forEach(function (s) {
        var item = document.createElement('li'), text = document.createElement('div');
        var name = document.createElement('strong'), detail = document.createElement('span');
        name.textContent = s.app || 'Web browser';
        detail.textContent = [s.deviceName, s.country, s.current ? 'this browser' : ago(s.lastSeenAt)].filter(Boolean).join(' · ');
        text.append(name, detail);
        item.append(text);
        if (!s.current) {
          var out = document.createElement('button');
          out.type = 'button'; out.className = 'btn btn--sm'; out.textContent = 'Sign out';
          out.addEventListener('click', function () {
            out.disabled = true;
            call('DELETE', 'sessions?id=' + encodeURIComponent(s.id)).then(loadSessions);
          });
          item.append(out);
        }
        list.append(item);
      });
    });
  }

  function signedIn(who) {
    user = who;
    email = who.email;
    if (app) return show('authorize');
    return loadSessions().then(function () { show('account'); });
  }

  function value(form, name) { var el = form.elements[name]; return el ? el.value : ''; }

  var submit = {
    signin: function (form) {
      email = value(form, 'email').trim();
      return call('POST', 'signin', { email: email, password: value(form, 'password') }).then(function (r) {
        if (r.ok) return signedIn(r.data.user);
        if (r.data.error === 'unverified') return show('verify');
        problem(form, r.data.error);
      });
    },
    signup: function (form) {
      email = value(form, 'email').trim();
      return call('POST', 'signup', { email: email, password: value(form, 'password'), name: value(form, 'name') }).then(function (r) {
        if (r.ok) return show('verify');
        problem(form, r.data.error);
      });
    },
    verify: function (form) {
      return call('POST', 'verify', { email: email, code: value(form, 'code').trim() }).then(function (r) {
        if (r.ok) return signedIn(r.data.user);
        problem(form, r.data.error);
      });
    },
    forgot: function (form) {
      email = value(form, 'email').trim();
      return call('POST', 'forgot', { email: email }).then(function (r) {
        if (r.ok) return show('reset');
        problem(form, r.data.error);
      });
    },
    reset: function (form) {
      return call('POST', 'reset', { email: email, code: value(form, 'code').trim(), password: value(form, 'password') }).then(function (r) {
        if (r.ok) return signedIn(r.data.user);
        problem(form, r.data.error);
      });
    },
    rename: function (form) {
      return call('PATCH', 'me', { name: value(form, 'name') }).then(function (r) {
        if (r.ok) { user = r.data.user; fill(); }
      });
    },
    password: function (form) {
      return call('POST', 'password', { current: value(form, 'current'), password: value(form, 'password') }).then(function (r) {
        if (!r.ok) return problem(form, r.data.error);
        form.reset();
        problem(form, 'Password changed. Every other session was signed out.', true);
        return loadSessions();
      });
    },
    'delete': function (form) {
      return call('DELETE', 'me', { password: value(form, 'password') }).then(function (r) {
        if (!r.ok) return problem(form, r.data.error);
        user = null;
        email = '';
        document.getElementById('acct-title').textContent = 'Your account is deleted';
        document.getElementById('acct-lead').textContent = 'Every computer signed in to it has been signed out.';
        all('[data-view]').forEach(function (el) { el.hidden = true; });
      });
    }
  };

  var actions = {
    resend: function (button) {
      return call('POST', 'resend', { email: email }).then(function (r) {
        problem(button.closest('form'), r.ok ? 'Sent. Check your inbox and spam folder.' : (MESSAGES[r.data.error] || MESSAGES.unavailable), true);
      });
    },
    allow: function (button) {
      return call('POST', 'authorize', {
        clientId: app.clientId, redirectUri: app.redirectUri, codeChallenge: app.codeChallenge,
        codeChallengeMethod: app.codeChallengeMethod, state: app.state
      }).then(function (r) {
        if (r.ok) { location.href = r.data.redirect; return; }
        if (r.data.error === 'signed_out') return show('signin', 'signed_out');
        problem(button.closest('[data-view]'), r.data.error);
      });
    },
    deny: function () {
      var back = new URL(app.redirectUri);
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('state', app.state);
      location.href = back.toString();
    },
    'switch': function () {
      return call('POST', 'signout').then(function () { user = null; show('signin'); });
    },
    signout: function () {
      return call('POST', 'signout').then(function () { user = null; show('signin'); });
    },
    'signout-others': function () {
      return call('DELETE', 'sessions').then(loadSessions);
    }
  };

  all('form').forEach(function (form) {
    var name = form.dataset.view || form.dataset.form;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (submit[name]) busy(form, function () { return submit[name](form); });
    });
  });
  root.addEventListener('click', function (event) {
    var go = event.target.closest('[data-go]'), act = event.target.closest('[data-action]');
    if (go) {
      var field = go.closest('form') && go.closest('form').elements.email;
      if (field && field.value) email = field.value.trim();
      show(go.dataset.go);
    } else if (act && actions[act.dataset.action]) {
      act.disabled = true;
      Promise.resolve(actions[act.dataset.action](act)).then(function () { act.disabled = false; });
    }
  });

  call('GET', 'me').then(function (r) {
    if (r.ok) return signedIn(r.data.user);
    show(location.hash === '#signup' ? 'signup' : 'signin', r.status === 503 ? 'not_configured' : '');
  });
})();
