// Sensoria ops dashboard (front end). Everything goes through /api/ops; this
// file holds no keys. All user-written text is put on the page with
// textContent, never innerHTML, because it comes straight from the contact form.
(function () {
  'use strict';

  var API = '/api/ops';
  var STATUS = [
    ['new', 'New'], ['replied', 'Replied'], ['call_booked', 'Call booked'],
    ['client', 'Client'], ['archived', 'Archived'],
  ];
  var SESSION_STATUS = [
    ['scheduled', 'Scheduled'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['no_show', 'No-show'],
  ];
  var EVENT_KINDS = [['note', 'Note'], ['call', 'Call'], ['email', 'Email'], ['session', 'Session'], ['task', 'Task']];
  var PACKAGES = ['Single Session', 'The Arc', 'Mentorship', 'Discovery call'];

  var $ = function (id) { return document.getElementById(id); };
  var view = $('view');

  // ---------- tiny DOM helper ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  function mount(node) { view.replaceChildren(node); }
  function label(list, key) {
    for (var i = 0; i < list.length; i++) if (list[i][0] === key) return list[i][1];
    return key;
  }
  function options(list, selected) {
    return list.map(function (o) { return h('option', { value: o[0], selected: o[0] === selected }, o[1]); });
  }

  // ---------- dates ----------
  function fmtDate(iso, withTime) {
    if (!iso) return 'No date';
    var d = new Date(iso);
    var opts = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    if (withTime) { opts.hour = 'numeric'; opts.minute = '2-digit'; opts.weekday = 'short'; }
    return d.toLocaleString(undefined, opts);
  }
  function daysSince(iso) {
    return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  }
  function waited(iso) {
    var n = daysSince(iso);
    return n <= 0 ? 'today' : n === 1 ? '1 day ago' : n + ' days ago';
  }
  function toLocalInput(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fromLocalInput(v) { return v ? new Date(v).toISOString() : null; }

  // ---------- api ----------
  function api(action, opts) {
    opts = opts || {};
    var url = API + '?action=' + encodeURIComponent(action);
    if (opts.query) Object.keys(opts.query).forEach(function (k) {
      if (opts.query[k] !== undefined && opts.query[k] !== '') url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(opts.query[k]);
    });
    var init = { credentials: 'same-origin', headers: {} };
    if (opts.body) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return { ok: false, error: 'Unexpected response.' }; }).then(function (data) {
        if (res.status === 401 && action !== 'login') { showLogin(); throw new Error('locked'); }
        if (!res.ok || !data.ok) { var e = new Error(data.error || 'Something went wrong.'); e.status = res.status; throw e; }
        return data;
      });
    });
  }

  var toastTimer;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 5000 : 2200);
  }
  function fail(err) {
    if (err && err.message === 'locked') return;
    toast(err && err.message ? err.message : 'Something went wrong.', true);
  }

  // ---------- PIN screen ----------
  var pin = '';
  var pinLength = 4;
  var busy = false;

  function drawDots() {
    var dots = $('pin-dots');
    dots.replaceChildren();
    for (var i = 0; i < pinLength; i++) dots.appendChild(h('span', { class: i < pin.length ? 'on' : '' }));
  }
  function pinMsg(text, err) {
    var m = $('pin-msg');
    m.textContent = text;
    m.className = 'pin-msg' + (err ? ' err' : '');
  }
  function press(k) {
    if (busy) return;
    if (k === 'clear') pin = '';
    else if (k === 'back') pin = pin.slice(0, -1);
    else if (/^\d$/.test(k) && pin.length < pinLength) pin += k;
    drawDots();
    if (pin.length === pinLength) submitPin();
  }
  function submitPin() {
    busy = true;
    pinMsg('Checking…');
    api('login', { body: { pin: pin } }).then(function () {
      pin = '';
      busy = false;
      showApp();
    }).catch(function (err) {
      pin = '';
      busy = false;
      drawDots();
      var dots = $('pin-dots');
      dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake');
      pinMsg(err.message, true);
    });
  }
  $('pad').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (b) press(b.getAttribute('data-k'));
  });
  document.addEventListener('keydown', function (e) {
    if ($('login').hidden) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Escape') press('clear');
  });

  function showLogin() {
    $('app').hidden = true;
    $('login').hidden = false;
    pin = '';
    drawDots();
    pinMsg('Enter your ' + pinLength + '-digit access PIN');
  }
  function showApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    route();
  }

  $('lock').addEventListener('click', function () {
    api('logout', { body: {} }).catch(function () {}).then(showLogin);
  });

  // ---------- shared pieces ----------
  function statusSelect(inq, onChanged) {
    var sel = h('select', { 'aria-label': 'Status for ' + (inq.name || 'enquiry') }, options(STATUS, inq.status));
    sel.addEventListener('change', function () {
      var prev = inq.status;
      sel.disabled = true;
      api('inquiry-status', { body: { id: inq.id, status: sel.value } }).then(function () {
        inq.status = sel.value;
        toast('Marked ' + label(STATUS, sel.value));
        if (onChanged) onChanged();
      }).catch(function (err) { sel.value = prev; fail(err); }).then(function () { sel.disabled = false; });
    });
    return sel;
  }
  function personName(inq) {
    return inq.name || (inq.clients && inq.clients.full_name) || inq.email || 'Unknown';
  }
  function inquiryRow(inq, opts) {
    opts = opts || {};
    var n = daysSince(inq.submitted_at);
    var stale = inq.status === 'new' && n >= 2;
    var msg = h('div', { class: 'msg', text: inq.message || '' });
    msg.addEventListener('click', function () { msg.classList.toggle('full'); });
    return h('div', { class: 'row' },
      h('div', null,
        h('div', { class: 'who' }, h('a', { href: '#/client/' + inq.client_id, text: personName(inq) })),
        h('div', { class: 'meta' },
          h('span', { class: stale ? 'late' : '', text: waited(inq.submitted_at) }),
          ' · ' + (inq.email || (inq.clients && inq.clients.email) || '') + ' · ' + inq.public_reference)),
      statusSelect(inq, opts.onChanged),
      msg);
  }
  function sessionLine(s, showClient) {
    return h('a', { class: 'row link', href: '#/client/' + s.client_id, style: 'text-decoration:none' },
      h('div', null,
        h('div', { class: 'who', text: showClient ? ((s.clients && s.clients.full_name) || 'Client') : (s.package || 'Session') }),
        h('div', { class: 'meta', text: fmtDate(s.scheduled_at, true) + ' · ' + s.duration_minutes + ' min' + (showClient && s.package ? ' · ' + s.package : '') })),
      s.status ? h('span', { class: 'badge s-' + s.status, text: label(SESSION_STATUS, s.status) }) : null);
  }
  function loading() { mount(h('div', { class: 'loading', text: 'Loading…' })); }
  function setTab(name) {
    document.querySelectorAll('#tabs a').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-tab') === name);
    });
  }

  // ---------- Overview ----------
  function overview() {
    setTab('overview');
    loading();
    Promise.all([api('summary'), api('inquiries', { query: { status: 'new' } })]).then(function (r) {
      var s = r[0].stats;
      var waiting = r[1].inquiries.slice().sort(function (a, b) { return new Date(a.submitted_at) - new Date(b.submitted_at); });
      var stat = function (n, l, href) { return h('a', { class: 'stat', href: href }, h('div', { class: 'n', text: String(n) }), h('div', { class: 'l', text: l })); };
      mount(h('div', null,
        h('h1', { text: greeting() }),
        h('p', { class: 'sub', text: waiting.length ? waiting.length + ' new ' + (waiting.length === 1 ? 'message is' : 'messages are') + ' waiting for a reply.' : 'Nothing new is waiting for a reply.' }),
        h('div', { class: 'stats' },
          stat(s.new_this_week, 'New enquiries this week', '#/inbox/all'),
          stat(s.open, 'Open enquiries', '#/inbox'),
          stat(s.active_clients, 'Active clients', '#/inbox/client'),
          stat(s.upcoming_sessions, 'Sessions coming up', '#/sessions')),
        h('div', { class: 'cols' },
          h('div', null,
            h('div', { class: 'section-head' }, h('h2', { text: 'Waiting on you' }), h('a', { class: 'back', href: '#/inbox', text: 'Whole inbox →' })),
            h('div', { class: 'panel' }, waiting.length ? waiting.map(function (i) { return inquiryRow(i, { onChanged: overview }); })
              : h('div', { class: 'empty', text: 'All caught up.' }))),
          h('div', null,
            h('div', { class: 'section-head' }, h('h2', { text: 'Next sessions' }), h('a', { class: 'back', href: '#/sessions', text: 'All →' })),
            h('div', { class: 'panel' }, r[0].next_sessions.length ? r[0].next_sessions.map(function (x) { return sessionLine(x, true); })
              : h('div', { class: 'empty', text: 'No sessions booked. Add one from a client’s page.' }))))));
    }).catch(fail);
  }
  function greeting() {
    var hr = new Date().getHours();
    return hr < 12 ? 'Good morning.' : hr < 18 ? 'Good afternoon.' : 'Good evening.';
  }

  // ---------- Inbox ----------
  var FILTERS = [['open', 'Open'], ['new', 'New'], ['replied', 'Replied'], ['call_booked', 'Call booked'], ['client', 'Clients'], ['archived', 'Archived'], ['all', 'All']];
  function inbox(filter) {
    setTab('inbox');
    filter = filter || 'open';
    loading();
    api('inquiries', { query: { status: filter } }).then(function (r) {
      var reload = function () { inbox(filter); };
      mount(h('div', null,
        h('h1', { text: 'Inbox' }),
        h('p', { class: 'sub', text: 'Every message from the contact form. Change the status as you go; each change is logged on the client’s timeline. Click a message to read all of it.' }),
        h('div', { class: 'chips' }, FILTERS.map(function (f) {
          return h('a', { class: 'chip' + (f[0] === filter ? ' active' : ''), href: f[0] === 'open' ? '#/inbox' : '#/inbox/' + f[0], style: 'text-decoration:none', text: f[1] });
        })),
        h('div', { class: 'panel' }, r.inquiries.length
          ? r.inquiries.map(function (i) { return inquiryRow(i, { onChanged: filter === 'all' ? null : reload }); })
          : h('div', { class: 'empty', text: 'Nothing here.' }))));
    }).catch(fail);
  }

  // ---------- Clients ----------
  function clientsView() {
    setTab('clients');
    var list = h('div', { class: 'panel' }, h('div', { class: 'empty', text: 'Loading…' }));
    var search = h('input', { type: 'search', placeholder: 'Search by name or email', 'aria-label': 'Search clients' });
    var timer;
    function load() {
      api('clients', { query: { q: search.value } }).then(function (r) {
        list.replaceChildren();
        if (!r.clients.length) { list.appendChild(h('div', { class: 'empty', text: 'No one found.' })); return; }
        r.clients.forEach(function (c) {
          list.appendChild(h('a', { class: 'row link', href: '#/client/' + c.id, style: 'text-decoration:none' },
            h('div', null, h('div', { class: 'who', text: c.full_name }), h('div', { class: 'meta', text: c.email + (c.phone ? ' · ' + c.phone : '') })),
            h('div', { class: 'meta', text: 'since ' + fmtDate(c.created_at) })));
        });
      }).catch(fail);
    }
    search.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(load, 250); });
    mount(h('div', null,
      h('h1', { text: 'Clients' }),
      h('p', { class: 'sub', text: 'Everyone who has written in, newest activity first.' }),
      h('div', { class: 'field', style: 'max-width:420px' }, search),
      list));
    search.focus();
    load();
  }

  // ---------- Client page ----------
  function clientPage(id) {
    setTab('clients');
    loading();
    api('client', { query: { id: id } }).then(function (r) {
      var c = r.client;
      var reload = function () { clientPage(id); };

      // contact + notes
      var nameIn = h('input', { type: 'text', value: c.full_name, 'aria-label': 'Name' });
      var phoneIn = h('input', { type: 'tel', value: c.phone || '', 'aria-label': 'Phone' });
      var notesIn = h('textarea', { 'aria-label': 'Notes about this client', placeholder: 'Background, pronouns, how they like to be contacted…' });
      notesIn.value = c.notes || '';
      var saveBtn = h('button', { type: 'button', class: 'btn primary small', text: 'Save' });
      saveBtn.addEventListener('click', function () {
        saveBtn.disabled = true;
        api('client-update', { body: { id: c.id, full_name: nameIn.value, phone: phoneIn.value, notes: notesIn.value } })
          .then(function () { toast('Saved'); $('client-name').textContent = nameIn.value; })
          .catch(fail).then(function () { saveBtn.disabled = false; });
      });

      // enquiries
      var inquiryList = h('div', { class: 'panel' }, r.inquiries.length ? r.inquiries.map(function (i) {
        var row = inquiryRow(Object.assign({}, i, { client_id: c.id }), { onChanged: reload });
        row.querySelector('.msg').classList.add('full');
        return row;
      }) : h('div', { class: 'empty', text: 'No enquiries.' }));

      // timeline
      var refs = {};
      r.inquiries.forEach(function (i) { refs[i.id] = i.public_reference; });
      var timeline = h('ul', { class: 'timeline' }, r.events.length ? r.events.map(function (e) {
        return h('li', null,
          h('div', null, h('span', { class: 'kind', text: e.event_type }), h('span', { class: 't-title', text: e.title })),
          h('div', { class: 't-meta', text: fmtDate(e.occurred_at, true) + ' · ' + e.direction + (r.inquiries.length > 1 ? ' · ' + (refs[e.inquiry_id] || '') : '') }),
          e.body ? h('div', { class: 't-body', text: e.body }) : null);
      }) : h('li', { class: 'empty', text: 'Nothing logged yet.' }));

      mount(h('div', null,
        h('a', { class: 'back', href: '#/clients', text: '← Clients' }),
        h('div', { class: 'client-head' },
          h('div', null,
            h('h1', { id: 'client-name', text: c.full_name }),
            h('div', { class: 'contact' }, h('a', { href: 'mailto:' + c.email, text: c.email }), c.phone ? ' · ' + c.phone : '', ' · first wrote ' + fmtDate(c.created_at)))),
        h('div', { class: 'cols' },
          h('div', null,
            h('div', { class: 'section-head' }, h('h2', { text: 'Enquiries' })),
            inquiryList,
            h('div', { class: 'section-head' }, h('h2', { text: 'Timeline' })),
            r.inquiries.length ? eventForm(r.inquiries, reload) : null,
            h('div', { class: 'panel', style: 'margin-top:12px' }, timeline)),
          h('div', null,
            h('div', { class: 'section-head' }, h('h2', { text: 'Details' })),
            h('div', { class: 'box' },
              h('div', { class: 'field' }, h('label', { text: 'Name' }), nameIn),
              h('div', { class: 'field' }, h('label', { text: 'Phone' }), phoneIn),
              h('div', { class: 'field' }, h('label', { text: 'Notes' }), notesIn),
              h('div', { class: 'actions' }, saveBtn)),
            h('div', { class: 'section-head' }, h('h2', { text: 'Sessions' })),
            sessionForm(c.id, reload),
            h('div', { class: 'panel', style: 'margin-top:12px' }, r.sessions.length
              ? r.sessions.map(sessionDetail)
              : h('div', { class: 'empty', text: 'No sessions yet.' }))))));
    }).catch(function (err) {
      if (err.status === 404 || err.status === 400) mount(h('div', null, h('a', { class: 'back', href: '#/clients', text: '← Clients' }), h('p', { class: 'sub', text: err.message })));
      else fail(err);
    });
  }

  function eventForm(inquiries, done) {
    var kind = h('select', { 'aria-label': 'Entry type' }, options(EVENT_KINDS, 'note'));
    var dir = h('select', { 'aria-label': 'Direction' }, options([['internal', 'Just a note'], ['outbound', 'I reached out'], ['inbound', 'They reached out']], 'internal'));
    var which = inquiries.length > 1
      ? h('select', { 'aria-label': 'Which enquiry' }, inquiries.map(function (i, n) { return h('option', { value: i.id, selected: n === 0 }, i.public_reference); }))
      : null;
    var title = h('input', { type: 'text', placeholder: 'e.g. Replied with times for a discovery call', 'aria-label': 'Title' });
    var body = h('textarea', { placeholder: 'Details (optional)', 'aria-label': 'Details', style: 'min-height:60px' });
    var btn = h('button', { type: 'submit', class: 'btn primary small', text: 'Add to timeline' });
    var form = h('form', { class: 'box' },
      h('div', { class: 'field' }, title),
      h('div', { class: 'field' }, body),
      h('div', { class: 'actions' }, kind, dir, which, btn));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!title.value.trim()) { title.focus(); return; }
      btn.disabled = true;
      api('event', { body: { inquiry_id: which ? which.value : inquiries[0].id, event_type: kind.value, direction: dir.value, title: title.value, body: body.value } })
        .then(function () { toast('Added'); done(); })
        .catch(function (err) { btn.disabled = false; fail(err); });
    });
    return form;
  }

  function packageInput(value) {
    var id = 'pkgs-' + Math.random().toString(36).slice(2);
    return [
      h('input', { type: 'text', list: id, value: value || '', placeholder: 'Package', 'aria-label': 'Package' }),
      h('datalist', { id: id }, PACKAGES.map(function (p) { return h('option', { value: p }); })),
    ];
  }

  function sessionForm(clientId, done) {
    var when = h('input', { type: 'datetime-local', 'aria-label': 'Date and time' });
    var pkg = packageInput('');
    var mins = h('input', { type: 'number', min: '5', max: '600', step: '5', value: '75', 'aria-label': 'Minutes' });
    var btn = h('button', { type: 'submit', class: 'btn primary small', text: 'Book session' });
    var form = h('form', { class: 'box' },
      h('div', { class: 'grid3' },
        h('div', null, h('label', { text: 'When' }), when),
        h('div', null, h('label', { text: 'Package' }), pkg),
        h('div', null, h('label', { text: 'Minutes' }), mins)),
      h('div', { class: 'actions', style: 'margin-top:12px' }, btn));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!when.value) { when.focus(); return; }
      btn.disabled = true;
      api('session-create', { body: { client_id: clientId, scheduled_at: fromLocalInput(when.value), package: pkg[0].value, duration_minutes: Number(mins.value) } })
        .then(function () { toast('Session booked'); done(); })
        .catch(function (err) { btn.disabled = false; fail(err); });
    });
    return form;
  }

  function sessionDetail(s) {
    var status = h('select', { 'aria-label': 'Session status' }, options(SESSION_STATUS, s.status));
    var when = h('input', { type: 'datetime-local', value: toLocalInput(s.scheduled_at), 'aria-label': 'Date and time' });
    var pkg = packageInput(s.package);
    var mins = h('input', { type: 'number', min: '5', max: '600', step: '5', value: String(s.duration_minutes), 'aria-label': 'Minutes' });
    var notes = h('textarea', { 'aria-label': 'Private session notes', placeholder: 'What came up, what to pick up next time…', style: 'min-height:140px' });
    notes.value = s.private_notes || '';
    var badge = h('span', { class: 'badge s-' + s.status, text: label(SESSION_STATUS, s.status) });
    var btn = h('button', { type: 'button', class: 'btn primary small', text: 'Save session' });
    btn.addEventListener('click', function () {
      btn.disabled = true;
      api('session-update', { body: { id: s.id, status: status.value, scheduled_at: fromLocalInput(when.value), package: pkg[0].value, duration_minutes: Number(mins.value), private_notes: notes.value } })
        .then(function () {
          s.status = status.value;
          badge.className = 'badge s-' + s.status;
          badge.textContent = label(SESSION_STATUS, s.status);
          toast('Saved');
        })
        .catch(fail).then(function () { btn.disabled = false; });
    });
    return h('details', { class: 'session' },
      h('summary', null,
        h('div', null, h('div', { class: 'who', text: s.package || 'Session' }), h('div', { class: 'meta', text: fmtDate(s.scheduled_at, true) + ' · ' + s.duration_minutes + ' min' })),
        badge),
      h('div', { class: 'inner' },
        h('div', { class: 'grid2' },
          h('div', { class: 'field' }, h('label', { text: 'When' }), when),
          h('div', { class: 'field' }, h('label', { text: 'Status' }), status)),
        h('div', { class: 'grid2' },
          h('div', { class: 'field' }, h('label', { text: 'Package' }), pkg),
          h('div', { class: 'field' }, h('label', { text: 'Minutes' }), mins)),
        h('div', { class: 'field' }, h('label', { text: 'Private notes' }), h('div', { class: 'lockline', text: 'Only visible here, behind the PIN.' }), notes),
        h('div', { class: 'actions' }, btn)));
  }

  // ---------- Sessions ----------
  function sessionsView(range) {
    setTab('sessions');
    range = range || 'upcoming';
    loading();
    api('sessions', { query: { range: range } }).then(function (r) {
      mount(h('div', null,
        h('h1', { text: 'Sessions' }),
        h('p', { class: 'sub', text: 'Book sessions and write notes from a client’s page.' }),
        h('div', { class: 'chips' }, [['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']].map(function (f) {
          return h('a', { class: 'chip' + (f[0] === range ? ' active' : ''), href: '#/sessions/' + f[0], style: 'text-decoration:none', text: f[1] });
        })),
        h('div', { class: 'panel' }, r.sessions.length ? r.sessions.map(function (s) { return sessionLine(s, true); })
          : h('div', { class: 'empty', text: range === 'upcoming' ? 'Nothing booked.' : 'No sessions yet.' }))));
    }).catch(fail);
  }

  // ---------- router ----------
  function route() {
    if ($('app').hidden) return;
    var parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
    window.scrollTo(0, 0);
    if (parts[0] === 'inbox') inbox(parts[1]);
    else if (parts[0] === 'clients') clientsView();
    else if (parts[0] === 'client' && parts[1]) clientPage(parts[1]);
    else if (parts[0] === 'sessions') sessionsView(parts[1]);
    else overview();
  }
  window.addEventListener('hashchange', route);

  // ---------- start ----------
  api('status').then(function (r) {
    if (r.pin_length) pinLength = r.pin_length;
    if (r.authed) showApp(); else showLogin();
  }).catch(function (err) {
    showLogin();
    pinMsg(err.message, true);
  });
})();
