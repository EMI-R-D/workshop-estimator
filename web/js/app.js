/* Workshop Estimator - user interface (no framework, no build step). */
(function () {
  'use strict';
  var E = window.Engine;

  // ================================================================ helpers
  function h(tag, a) {
    var el = document.createElement(tag);
    if (a) Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function esc(s) { return String(s == null ? '' : s); }

  var NF0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  var NF2 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  var NF3 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
  function fmtM(v) { if (v === '-' ) return '-'; if (typeof v !== 'number' || !isFinite(v)) return ''; if (Math.abs(v) < 0.5) return '-'; return NF0.format(v); }
  function fmtM0(v) { if (typeof v !== 'number' || !isFinite(v)) return ''; return NF0.format(v); }
  function fmtQ(v) { if (typeof v !== 'number' || !isFinite(v)) return ''; if (v === 0) return '-'; return NF3.format(v); }
  function fmtD(v) { if (typeof v !== 'number' || !isFinite(v)) return ''; if (v === 0) return '-'; return NF2.format(v); }
  function fmtPct(v) { if (typeof v !== 'number' || !isFinite(v)) return ''; return NF2.format(v * 100) + '%'; }
  function fmtDate(t) { var d = new Date(t * 1000); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }

  function toast(msg, err) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, err ? 6000 : 2600);
  }

  // ================================================================ api
  // All storage goes through Store (github.js): a private GitHub repository.
  function api(method, url, body) { return window.Store.api(method, url, body); }

  // ================================================================ state
  var S = {
    route: [], projects: null, project: null, result: null, library: null,
    saveTimer: null, draftTimer: null, saving: null, dirty: false, saveError: null, libDirty: false, libTimer: null
  };
  var updaters = [];
  // Edits are kept on this computer at once (a "draft") and saved to GitHub after a pause,
  // so the repository history has one commit per burst of work, not one per keystroke.
  var SYNC_DELAY = 15000;

  function setSaveState() {
    var el = document.getElementById('saveState');
    el.className = 'save-state';
    el.title = '';
    if (S.saveError) { el.textContent = S.saveError; el.className = 'save-state err'; el.title = 'Click to try again'; }
    else if (S.saving) el.textContent = 'Saving to GitHub…';
    else if (S.dirty || S.libDirty) { el.textContent = 'Kept on this computer · saving soon'; el.title = 'Click (or Ctrl+S) to save to GitHub now'; }
    else if (S.project || S.library) el.textContent = 'Saved to GitHub';
    else el.textContent = '';
  }

  function recalc() {
    if (S.project) {
      try { S.result = E.computeProject(S.project); }
      catch (e) { console.error(e); }
    }
    updaters.forEach(function (u) { try { u(); } catch (e) { console.error(e); } });
  }

  function draftKey(id) { return 'estimator:draft:' + id; }
  function readDraft(id) { try { return JSON.parse(localStorage.getItem(draftKey(id)) || 'null'); } catch (e) { return null; } }
  function keepDraft() {
    clearTimeout(S.draftTimer);
    if (!S.project || !S.dirty) return;
    try { localStorage.setItem(draftKey(S.project.id), JSON.stringify({ base: S.project.rev, at: Date.now(), project: S.project })); }
    catch (e) { console.warn('Could not keep a draft on this computer', e); }
  }
  function dropDraft(id, upTo) {
    var d = readDraft(id);
    if (d && (!upTo || d.at <= upTo)) localStorage.removeItem(draftKey(id));
  }

  // Called after any edit to the open project
  function changed(structural) {
    S.dirty = true;
    if (structural) render(); else recalc();
    clearTimeout(S.draftTimer); S.draftTimer = setTimeout(keepDraft, 400);
    scheduleSave();
    setSaveState();
  }
  function scheduleSave() {
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, SYNC_DELAY);
  }
  function saveNow() {
    clearTimeout(S.saveTimer);
    if (S.saving) return S.saving.then(saveNow);
    if (!S.project || !S.dirty) return Promise.resolve();
    keepDraft();
    var p = S.project, started = Date.now();
    S.dirty = false;
    p.cachedTotal = S.result ? S.result.summary.total : null;
    S.saving = api('PUT', '/api/projects/' + p.id, p).then(function (r) {
      p.rev = r.rev; p.updatedAt = r.updatedAt; S.saveError = null;
      dropDraft(p.id, started);
      if (S.dirty && S.project === p) keepDraft();     // edits made while saving: keep them against the new version
    }).catch(function (e) {
      S.dirty = true;
      S.saveError = e.status === 409 ? 'Saved elsewhere since you opened it — reload' : 'Not saved to GitHub: ' + e.message;
      toast(S.saveError + (e.status === 409 ? '' : ' (your changes are kept on this computer)'), true);
    }).then(function () { S.saving = null; setSaveState(); });
    setSaveState();
    return S.saving;
  }
  window.addEventListener('beforeunload', function (e) {
    if (S.dirty || S.saving || S.libDirty) { keepDraft(); saveNow(); e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { keepDraft(); if (S.dirty) saveNow(); if (S.libDirty) saveLibrary(); }
  });

  function libChanged() {
    S.libDirty = true; setSaveState();
    clearTimeout(S.libTimer);
    S.libTimer = setTimeout(saveLibrary, 5000);
  }
  function saveLibrary() {
    clearTimeout(S.libTimer);
    if (!S.libDirty || !S.library) return Promise.resolve();
    S.libDirty = false;
    return api('PUT', '/api/standards', S.library).then(function () { setSaveState(); })
      .catch(function (e) { S.libDirty = true; setSaveState(); toast('Price lists not saved: ' + e.message, true); });
  }

  // ================================================================ inputs
  function textToRaw(t, pct) {
    t = String(t).trim();
    if (t === '') return null;
    var plain = t.replace(/,/g, '');
    if (/^-?\d*\.?\d+(e-?\d+)?$/i.test(plain)) { var n = Number(plain); return pct ? n / 100 : n; }
    if (pct) { var v = E.parseExpr(t); return isNaN(v) || v === null ? t : v / 100; }
    return t;
  }
  function rawToText(v, pct) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return pct ? String(+(v * 100).toPrecision(12)) : String(+v.toPrecision(15));
    return String(v);
  }
  // number input bound to obj[key]; accepts arithmetic like =2.337/6
  function numIn(obj, key, o) {
    o = o || {};
    var el = h('input', { type: 'text', inputmode: 'decimal', class: 'num' + (o.cls ? ' ' + o.cls : ''),
      'data-k': o.k || null, value: rawToText(obj[key], o.pct), title: o.title || null, autocomplete: 'off' });
    if (o.placeholder) { var up = function () { el.placeholder = o.placeholder(); }; up(); updaters.push(up); }
    function check() { el.classList.toggle('bad', typeof obj[key] === 'string' && E.isBadNumber(obj[key])); }
    el.addEventListener('input', function () { obj[key] = textToRaw(el.value, o.pct); check(); (o.onInput || changed)(); });
    el.addEventListener('change', function () { if (o.onChange) o.onChange(); });
    check();
    if (o.pct) return h('span', { class: 'pct-wrap' }, el, h('span', null, '%'));
    return el;
  }
  function txtIn(obj, key, o) {
    o = o || {};
    var el = h('input', { type: 'text', class: o.cls || null, 'data-k': o.k || null, value: esc(obj[key]), list: o.list || null,
      placeholder: o.placeholder || null, autocomplete: 'off' });
    el.addEventListener('input', function () { obj[key] = el.value; (o.onInput || changed)(); });
    if (o.onChange) el.addEventListener('change', function () { o.onChange(el.value); });
    return el;
  }
  function selIn(obj, key, options, o) {
    o = o || {};
    var el = h('select', { class: o.cls || null, 'data-k': o.k || null });
    var cur = obj[key] == null ? '' : String(obj[key]);
    var found = false;
    options.forEach(function (op) {
      var v = typeof op === 'object' ? op.value : op, l = typeof op === 'object' ? op.label : op;
      if (String(v) === cur) found = true;
      el.appendChild(h('option', { value: v, selected: String(v) === cur }, l));
    });
    if (!found && cur !== '') el.insertBefore(h('option', { value: cur, selected: true }, cur + ' (not in list)'), el.firstChild);
    el.addEventListener('change', function () {
      obj[key] = el.value;
      if (o.onChange) o.onChange(el.value); else changed(!!o.structural);
    });
    return el;
  }
  function out(fn, cls) {
    var s = h('span', { class: cls || null });
    var up = function () { var v; try { v = fn(); } catch (e) { v = ''; } s.textContent = v == null ? '' : v; };
    up(); updaters.push(up);
    return s;
  }
  function field(label, input, cls) { return h('div', { class: 'field' + (cls ? ' ' + cls : '') }, h('label', null, label), input); }

  function confirmBox(title, msg, okLabel, danger) {
    return new Promise(function (resolve) {
      var d = h('dialog', null,
        h('div', { class: 'dhead' }, title),
        h('div', { class: 'dbody' }, msg),
        h('div', { class: 'dfoot' },
          h('button', { class: 'btn', onclick: function () { d.close(); resolve(false); } }, 'Cancel'),
          h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: function () { d.close(); resolve(true); } }, okLabel || 'OK')));
      document.body.appendChild(d);
      d.addEventListener('close', function () { setTimeout(function () { d.remove(); }, 0); });
      d.showModal();
    });
  }
  function pickFile(accept) {
    return new Promise(function (resolve) {
      var i = h('input', { type: 'file', accept: accept, style: { display: 'none' } });
      i.addEventListener('change', function () { resolve(i.files[0] || null); i.remove(); });
      document.body.appendChild(i); i.click();
    });
  }
  function download(blob, name) {
    var a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // collapsible card; open state remembered per key
  function card(key, title, totalFn, body, opts) {
    opts = opts || {};
    var stored = localStorage.getItem('card:' + key);
    var open = stored === null ? opts.open !== false : stored === '1';
    var c = h('div', { class: 'card' + (open ? ' open' : '') });
    var head = h('div', { class: 'head' }, h('span', { class: 'chev' }, '▸'), h('h3', null, title),
      opts.extra || null,
      totalFn ? h('span', { class: 'total' }, opts.totalLabel ? h('span', { class: 'lbl' }, opts.totalLabel) : null, out(totalFn)) : null);
    head.addEventListener('click', function (e) {
      if (e.target.closest('input,select,button,a')) return;
      c.classList.toggle('open');
      localStorage.setItem('card:' + key, c.classList.contains('open') ? '1' : '0');
    });
    c.appendChild(head);
    c.appendChild(h('div', { class: 'body' }, body));
    return c;
  }

  // generic editable table
  function table(rows, cols, o) {
    o = o || {};
    var thead = h('thead', null, h('tr', null, o.index !== false ? h('th', null, '') : null,
      cols.map(function (c) { return h('th', { class: c.n ? 'n' : null, title: c.title || null, style: c.w ? { minWidth: c.w + 'px' } : null }, c.label); }),
      o.onDelete ? h('th', null, '') : null));
    var tbody = h('tbody');
    if (!rows.length) {
      tbody.appendChild(h('tr', { class: 'empty-row' }, h('td', { colspan: cols.length + 2 }, o.empty || 'No rows yet')));
    }
    rows.forEach(function (r, i) {
      var tr = h('tr', { class: o.rowClass ? o.rowClass(r, i) : null });
      if (o.index !== false) tr.appendChild(h('td', { class: 'idx' }, i + 1));
      cols.forEach(function (c) {
        tr.appendChild(h('td', { class: (c.n ? 'n' : '') + (c.ro ? ' c' : '') }, c.render(r, i)));
      });
      if (o.onDelete) tr.appendChild(h('td', null, h('button', { class: 'icon-btn', title: 'Delete row', onclick: function () { o.onDelete(i); } }, '×')));
      if (o.rowUpdater) updaters.push(function () { tr.className = o.rowClass ? (o.rowClass(r, i) || '') : ''; });
      tbody.appendChild(tr);
    });
    var t = h('table', { class: 'grid' }, thead, tbody);
    if (o.foot) t.appendChild(h('tfoot', null, o.foot));
    var wrap = h('div', null, h('div', { class: 'tablewrap' }, t));
    if (o.onAdd) wrap.appendChild(h('div', { class: 'table-actions' },
      h('button', { class: 'btn sm', onclick: o.onAdd }, '+ ' + (o.addLabel || 'Add row')), o.actions || null));
    return wrap;
  }

  // ================================================================ routing
  function parseRoute() {
    var hsh = location.hash.replace(/^#\/?/, '');
    return hsh ? hsh.split('/').map(decodeURIComponent) : [];
  }
  window.addEventListener('hashchange', function () { route(); });

  function leave() {
    // save what is pending before moving to another page
    var w = [];
    if (S.dirty || S.saving) w.push(saveNow());
    if (S.libDirty) w.push(saveLibrary());
    return Promise.all(w).then(function () {
      // a project that could not be saved keeps its draft on this computer; it is offered again when reopened
      if (S.saveError) { S.saveError = null; S.dirty = false; }
    });
  }

  function route() {
    var r = parseRoute();
    S.route = r;
    if (!window.Store.ready() && r[0] !== 'connect') { location.hash = '#/connect'; return; }
    if (r[0] === 'connect') {
      leave().then(function () { S.project = null; S.result = null; render(); });
    } else if (r[0] === 'p' && r[1]) {
      if (!S.project || S.project.id !== r[1]) {
        var go = function () {
          return api('GET', '/api/projects/' + r[1]).then(function (p) {
            return withDraft(p).then(function (p2) {
              S.project = p2; S.saveError = null; buildDatalists(); recalc(); render();
              if (S.dirty) scheduleSave();
            });
          }).catch(function (e) { toast('Could not open project: ' + e.message, true); location.hash = '#/'; });
        };
        leave().then(go);
        return;
      }
      render();
    } else if (r[0] === 'library') {
      leave().then(function () {
        S.project = null; S.result = null;
        if (!S.library) api('GET', '/api/standards').then(function (s) { S.library = s || false; render(); })
          .catch(function (e) { toast('Could not load price lists: ' + e.message, true); });
        else render();
      });
    } else {
      leave().then(function () {
        S.project = null; S.result = null;
        if (S.projects === null) render();   // shows "Loading…"
        api('GET', '/api/projects').then(function (l) { S.projects = l; render(); })
          .catch(function (e) { S.projects = S.projects || []; render(); toast('Could not load projects: ' + e.message, true); });
      });
    }
  }

  // If this computer kept changes to the project that never reached GitHub, offer them back.
  function withDraft(p) {
    var d = readDraft(p.id);
    if (!d || !d.project) { S.dirty = false; return Promise.resolve(p); }
    var strip = function (x) { var o = Object.assign({}, x); delete o.rev; delete o.updatedAt; delete o.cachedTotal; return JSON.stringify(o); };
    if (strip(d.project) === strip(p)) { dropDraft(p.id); S.dirty = false; return Promise.resolve(p); }
    var when = new Date(d.at).toLocaleString();
    if (d.base === p.rev) {
      var mine = d.project; mine.rev = p.rev; S.dirty = true;
      toast('Restored changes from ' + when + ' that had not been saved to GitHub yet');
      return Promise.resolve(mine);
    }
    return confirmBox('Unsaved changes on this computer',
      'This computer has changes to "' + (p.name || 'this project') + '" from ' + when + ' that never reached GitHub, and a newer version has been saved there since (' +
      (p.updatedAt ? new Date(p.updatedAt).toLocaleString() : 'unknown time') + '). Keep the changes from this computer? They will replace the newer version (which stays in the version history). Choose Cancel to discard them.',
      'Keep my changes').then(function (ok) {
      if (!ok) { dropDraft(p.id); S.dirty = false; return p; }
      var mine = d.project; mine.rev = p.rev; S.dirty = true; return mine;
    });
  }

  // re-render the whole view, keeping scroll position and the focused input
  function render() {
    var app = document.getElementById('app');
    var focusKey = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-k');
    var selStart = null;
    try { selStart = document.activeElement.selectionStart; } catch (e) { /* select */ }
    var scroll = window.scrollY;
    updaters = [];
    app.innerHTML = '';
    // results must cover every assembly before views read them (e.g. one just added or duplicated)
    if (S.project) { try { S.result = E.computeProject(S.project); } catch (e) { console.error(e); } }
    var r = S.route;
    var view;
    if (r[0] === 'connect') view = connectView();
    else if (r[0] === 'p' && S.project) view = projectView(r);
    else if (r[0] === 'library' && S.library) view = libraryView();
    else if (r[0] === 'library' && S.library === false) view = noLibraryView();
    else view = homeView();
    app.appendChild(view);
    crumbs();
    recalc();
    setSaveState();
    window.scrollTo(0, scroll);
    if (focusKey) {
      var el = app.querySelector('[data-k="' + focusKey.replace(/"/g, '\\"') + '"]');
      if (el) { el.focus(); try { if (selStart != null) el.setSelectionRange(selStart, selStart); } catch (e) { /* */ } }
    }
  }

  function crumbs() {
    var c = document.getElementById('crumbs');
    c.innerHTML = '';
    var r = S.route;
    if (r[0] === 'p' && S.project) {
      c.appendChild(h('span', null, '›'));
      c.appendChild(h('a', { href: '#/p/' + S.project.id }, (S.project.number ? S.project.number + ' · ' : '') + (S.project.name || 'Untitled project')));
      if (r[2] === 'a') {
        var a = findAssembly(r[3]);
        if (a) { c.appendChild(h('span', null, '›')); c.appendChild(h('a', { href: location.hash }, a.name)); }
      }
    } else if (r[0] === 'library') {
      c.appendChild(h('span', null, '›')); c.appendChild(h('a', { href: '#/library' }, 'Price lists'));
    }
  }

  // ================================================================ datalists
  var DL = { all: 'dl-mat-all', cat: {}, sub: {} };
  function buildDatalists(std) {
    std = std || (S.project && S.project.standards);
    var box = document.getElementById('datalists');
    box.innerHTML = '';
    DL.cat = {}; DL.sub = {};
    if (!std) return;
    var mats = std.materials || [];
    function mk(id, list) {
      var d = h('datalist', { id: id });
      list.forEach(function (m) { d.appendChild(h('option', { value: m.material })); });
      box.appendChild(d);
    }
    mk(DL.all, mats);
    var cats = {}, subs = {};
    mats.forEach(function (m) {
      (cats[m.category] = cats[m.category] || []).push(m);
      (subs[m.category + '|' + m.subcategory] = subs[m.category + '|' + m.subcategory] || []).push(m);
    });
    Object.keys(cats).forEach(function (k, i) { DL.cat[k] = 'dl-c' + i; mk('dl-c' + i, cats[k]); });
    Object.keys(subs).forEach(function (k, i) { DL.sub[k] = 'dl-s' + i; mk('dl-s' + i, subs[k]); });
  }
  function categoriesOf(std) {
    var seen = {}, out = [];
    E.CATS.forEach(function (c) { seen[c.name] = 1; out.push(c.name); });
    (std.materials || []).forEach(function (m) { if (m.category && !seen[m.category]) { seen[m.category] = 1; out.push(m.category); } });
    return out;
  }
  function subcategoriesOf(std, cat) {
    var seen = {}, out = [];
    (std.materials || []).forEach(function (m) {
      if ((!cat || m.category === cat) && m.subcategory && !seen[m.subcategory]) { seen[m.subcategory] = 1; out.push(m.subcategory); }
    });
    return out;
  }
  function gcOptions(std, cat) {
    var seen = {}, out = [''];
    (std.generalConditions || []).forEach(function (g) {
      if (g.category === cat && !seen[g.description]) { seen[g.description] = 1; out.push(g.description); }
    });
    return out;
  }

  // ================================================================ CONNECT (GitHub settings)
  function connectView() {
    var c = window.Store.cfg();
    var f = { owner: c.owner, repo: c.repo, branch: c.branch, token: '' };
    var status = h('div');
    function inp(key, attrs) {
      return h('input', Object.assign({ value: f[key], oninput: function (e) { f[key] = e.target.value.trim(); } }, attrs || {}));
    }
    function save() {
      var cfg = { owner: f.owner, repo: f.repo, branch: f.branch || 'main', token: f.token || c.token };
      if (!cfg.owner || !cfg.repo || !cfg.token) { status.replaceChildren(h('div', { class: 'notice warn' }, 'Fill in the organization, the data repository and an access token.')); return; }
      status.replaceChildren(h('div', { class: 'notice info' }, 'Checking with GitHub…'));
      window.Store.test(cfg).then(function (r) {
        window.Store.setCfg(cfg);
        S.projects = null; S.library = null;
        status.replaceChildren(h('div', { class: 'notice' }, 'Connected as ' + r.login + ' to ' + cfg.owner + '/' + cfg.repo + (r.private ? ' (private)' : ' — WARNING: this repository is PUBLIC') + '.'));
        if (r.private) setTimeout(function () { location.hash = '#/'; }, 700);
      }).catch(function (e) { status.replaceChildren(h('div', { class: 'notice warn' }, e.message)); });
    }
    var tokenUrl = 'https://github.com/settings/personal-access-tokens/new';
    return h('div', { class: 'page narrow' },
      h('h1', null, 'Connect to GitHub'),
      h('p', { class: 'muted' }, 'Projects and price lists are kept in a private GitHub repository. This browser talks to it directly with your own access token, which is stored only in this browser.'),
      h('div', { class: 'card open' }, h('div', { class: 'body' }, h('div', { class: 'fields one' },
        field('Organization (owner)', inp('owner', { placeholder: 'e.g. the R&D organization name' })),
        field('Data repository', inp('repo', { placeholder: 'workshop-estimator-data' })),
        field('Branch', inp('branch', { placeholder: 'main' })),
        field('Access token' + (c.token ? ' (one is saved — leave blank to keep it)' : ''),
          inp('token', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' }))),
        h('div', { class: 'row', style: { marginTop: '14px' } },
          h('button', { class: 'btn primary', onclick: save }, 'Check and save'),
          c.token ? h('button', { class: 'btn', onclick: function () { window.Store.forget(); toast('Token removed from this browser'); render(); } }, 'Forget token on this computer') : null,
          h('div', { class: 'grow' }),
          window.Store.ready() ? h('a', { class: 'btn', href: '#/' }, 'Back to projects') : null),
        status)),
      h('h3', null, 'Making an access token (once per person, about 5 minutes)'),
      h('ol', { class: 'steps' },
        h('li', null, 'Ask the organization owner to give your GitHub account access to the data repository.'),
        h('li', null, 'Open ', h('a', { href: tokenUrl, target: '_blank', rel: 'noopener' }, 'GitHub → Settings → Fine-grained tokens → Generate new token'), '.'),
        h('li', null, 'Resource owner: the organization. Expiration: up to 1 year (put a reminder in your calendar).'),
        h('li', null, 'Repository access: Only select repositories → the data repository.'),
        h('li', null, 'Permissions → Repository permissions → Contents: Read and write. Nothing else is needed.'),
        h('li', null, 'Generate the token, copy it, paste it above and press Check and save. If the organization requires approval, the token works once an owner approves it.')),
      h('p', { class: 'hint' }, 'On a shared computer, use "Forget token on this computer" when you are done.'));
  }

  function noLibraryView() {
    return h('div', { class: 'page narrow' },
      h('h1', null, 'Price lists'),
      h('div', { class: 'notice warn' }, 'The data repository has no library price lists yet (standards.json).'),
      h('p', null, 'Load them from the Workshop Project Estimate Template workbook: Labor Rates and Crews, Standard Material Costs, General Conditions Standard and the Assembly TEMPLATE defaults.'),
      h('button', { class: 'btn primary', onclick: function () {
        pickFile('.xlsm,.xlsx').then(function (f) {
          if (!f) return;
          toast('Reading ' + f.name + '…');
          return f.arrayBuffer().then(function (buf) { return api('POST', '/api/import?what=standards&filename=' + encodeURIComponent(f.name), buf); })
            .then(function (std2) { return api('PUT', '/api/standards', std2).then(function () { S.library = std2; render(); toast('Price lists loaded from ' + f.name); }); });
        }).catch(function (e) { toast(e.message, true); });
      } }, 'Load from a workbook…'));
  }

  // ================================================================ HOME
  function homeView() {
    var list = S.projects || [];
    var drop = h('div', { class: 'dropzone' }, 'Drop an estimate workbook (.xlsm) here to import it, or ',
      h('a', { href: '#', onclick: function (e) { e.preventDefault(); importWorkbook(); } }, 'choose a file'), '.');
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { var f = e.dataTransfer.files[0]; if (f) importWorkbook(f); });

    return h('div', { class: 'page' },
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('h1', null, 'Projects'),
          h('div', { class: 'muted' }, 'Each project holds its assemblies and its own copy of the price lists.')),
        h('button', { class: 'btn', onclick: function () { importJson(); } }, 'Open backup (.json)'),
        h('button', { class: 'btn', onclick: function () { importWorkbook(); } }, 'Import workbook'),
        h('button', { class: 'btn primary', onclick: newProject }, '+ New project')),
      h('div', { style: { height: '16px' } }),
      list.length ? h('div', { class: 'proj-list' }, list.map(function (p) {
        return h('a', { class: 'proj', href: '#/p/' + p.id },
          h('div', null, h('div', { class: 'nm' }, p.name || 'Untitled project'), h('div', { class: 'muted small' }, p.number ? 'Project ' + p.number : '')),
          h('div', { class: 'muted small' }, p.assemblies + ' assembl' + (p.assemblies === 1 ? 'y' : 'ies')),
          h('div', { class: 'num right' }, p.total != null ? NF0.format(p.total) + ' UGX' : ''),
          h('div', { class: 'muted small' }, 'Saved ' + fmtDate(p.updated)));
      })) : S.projects === null ? h('div', { class: 'notice info' }, 'Loading projects from GitHub…') : h('div', { class: 'notice info' }, 'No projects yet. Start a new one, or import one of your existing estimate workbooks.'),
      h('div', { style: { height: '18px' } }),
      drop);
  }

  function newProject() {
    api('GET', '/api/standards').then(function (std) {
      if (!std) { location.hash = '#/library'; throw new Error('Load the library price lists first (from the template workbook).'); }
      S.library = std;
      var p = { name: 'New project', number: '', steelRate: 12000, calcMode: 'corrected', standards: clone(std), assemblies: [] };
      p.assemblies.push(E.newAssembly(p.standards, 'Assembly 1'));
      return api('POST', '/api/projects', p);
    }).then(function (p) {
      S.project = p; buildDatalists(); recalc();
      location.hash = '#/p/' + p.id + '/info';
    }).catch(function (e) { toast(e.message, true); });
  }

  function importWorkbook(file) {
    (file ? Promise.resolve(file) : pickFile('.xlsm,.xlsx')).then(function (f) {
      if (!f) return;
      toast('Reading ' + f.name + '…');
      return f.arrayBuffer().then(function (buf) {
        return api('POST', '/api/import?filename=' + encodeURIComponent(f.name), buf, true);
      }).then(function (p) {
        toast('Imported ' + p.assemblies.length + ' assemblies from ' + f.name);
        location.hash = '#/p/' + p.id;
      });
    }).catch(function (e) { toast('Import failed: ' + e.message, true); });
  }
  function importJson() {
    pickFile('.json').then(function (f) {
      if (!f) return;
      return f.text().then(function (t) {
        var p = JSON.parse(t);
        if (!p.assemblies || !p.standards) throw new Error('Not an estimate backup file');
        delete p.id; delete p.rev;
        return api('POST', '/api/projects', p);
      }).then(function (p) { location.hash = '#/p/' + p.id; });
    }).catch(function (e) { toast('Could not open backup: ' + e.message, true); });
  }

  // ================================================================ PROJECT
  function findAssembly(id) { return (S.project.assemblies || []).filter(function (a) { return a.id === id; })[0]; }
  function asmIndex(id) { for (var i = 0; i < S.project.assemblies.length; i++) if (S.project.assemblies[i].id === id) return i; return -1; }

  function projectView(r) {
    var p = S.project;
    var sub = r[2] || 'summary';
    var main;
    if (sub === 'a' && findAssembly(r[3])) main = assemblyView(findAssembly(r[3]));
    else if (sub === 'report') main = reportView();
    else if (sub === 'prices') main = pricesView(p.standards, true);
    else if (sub === 'info') main = infoView();
    else main = summaryView();

    var nav = h('div', { class: 'side' },
      h('h4', null, 'Project'),
      navLink('#/p/' + p.id, 'Summary', sub === 'summary', function () { return fmtM(S.result && S.result.summary.total); }),
      navLink('#/p/' + p.id + '/report', 'Job Cost Report', sub === 'report'),
      navLink('#/p/' + p.id + '/info', 'Project details', sub === 'info'),
      navLink('#/p/' + p.id + '/prices', 'Project price lists', sub === 'prices'),
      h('h4', null, 'Assemblies'),
      p.assemblies.map(function (a, i) {
        var lnk = navLink('#/p/' + p.id + '/a/' + a.id, a.name || '(no name)', sub === 'a' && r[3] === a.id, function () {
          var res = S.result && S.result.assemblies[i]; return res ? fmtM(res.E.total) : '';
        });
        var w = S.result && S.result.assemblies[i] && S.result.assemblies[i].warnings.length;
        if (w) lnk.insertBefore(h('span', { class: 'badge', title: w + ' warning(s)' }, w), lnk.lastChild);
        return lnk;
      }),
      h('div', { class: 'add' }, h('button', { class: 'btn sm', onclick: addAssembly }, '+ New assembly')));
    return h('div', { class: 'shell' }, nav, h('div', { class: 'main' }, main));
  }
  function navLink(href, label, on, subFn) {
    return h('a', { class: 'nav' + (on ? ' on' : ''), href: href }, h('span', null, label), subFn ? out(subFn, 'sub') : null);
  }

  function uniqueName(base) {
    var names = {}; S.project.assemblies.forEach(function (a) { names[a.name] = 1; });
    if (!names[base]) return base;
    var n = 2; while (names[base + ' ' + n]) n++; return base + ' ' + n;
  }
  function addAssembly() {
    // like the workbook's "New Assembly" button: "Assembly N", N = count + 1
    var n = S.project.assemblies.length + 1, name = 'Assembly ' + n;
    while (S.project.assemblies.some(function (a) { return a.name === name; })) name = 'Assembly ' + (++n);
    var a = E.newAssembly(S.project.standards, name);
    S.project.assemblies.push(a);
    S.dirty = true; scheduleSave();
    location.hash = '#/p/' + S.project.id + '/a/' + a.id;
  }

  function modeControl() {
    var p = S.project;
    return h('div', { class: 'row' },
      h('div', { class: 'seg' },
        h('button', { class: p.calcMode !== 'original' ? 'on' : '', onclick: function () { p.calcMode = 'corrected'; changed(true); } }, 'Corrected formulas'),
        h('button', { class: p.calcMode === 'original' ? 'on' : '', onclick: function () { p.calcMode = 'original'; changed(true); } }, 'Match original workbook')),
      h('a', { href: '#', class: 'small', onclick: function (e) { e.preventDefault(); showFixes(); } }, 'What is the difference?'));
  }
  function showFixes() {
    var d = h('dialog', null, h('div', { class: 'dhead' }, 'Corrected formulas vs. the original workbook'),
      h('div', { class: 'dbody' },
        h('p', null, '"Match original workbook" gives exactly the numbers the Excel template gives, including the errors below. "Corrected formulas" fixes them.'),
        E.FIXES.map(function (f) { return h('div', { style: { margin: '12px 0' } }, h('b', null, f.title), h('div', { class: 'muted' }, f.detail)); })),
      h('div', { class: 'dfoot' }, h('button', { class: 'btn primary', onclick: function () { d.close(); } }, 'Close')));
    document.body.appendChild(d); d.addEventListener('close', function () { d.remove(); }); d.showModal();
  }

  // ---------------------------------------------------------------- info
  function infoView() {
    var p = S.project;
    return h('div', null,
      h('h1', null, 'Project details'),
      h('div', { class: 'card open' }, h('div', { class: 'body' },
        h('div', { class: 'fields' },
          field('Project name', txtIn(p, 'name', { k: 'p.name', onInput: function () { changed(); crumbs(); } }), 'span2'),
          field('Project number', txtIn(p, 'number', { k: 'p.number', onInput: function () { changed(); crumbs(); } })),
          field('Standard market rate (UGX per kg steel)', numIn(p, 'steelRate', { k: 'p.steel' }))),
        h('div', { style: { height: '14px' } }),
        h('div', { class: 'field' }, h('label', null, 'Calculation'), modeControl()),
        p.importedFrom ? h('p', { class: 'hint' }, 'Imported from ' + p.importedFrom + '.') : null)),
      h('div', { class: 'card open' }, h('div', { class: 'body' },
        h('h3', null, 'Files'),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('button', { class: 'btn', onclick: exportExcel }, 'Export to Excel'),
          h('button', { class: 'btn', onclick: exportJson }, 'Download backup (.json)'),
          h('button', { class: 'btn', onclick: duplicateProject }, 'Duplicate project'),
          h('button', { class: 'btn', onclick: showHistory }, 'Restore an earlier version'),
          h('div', { class: 'grow' }),
          h('button', { class: 'btn danger', onclick: deleteProject }, 'Delete project')),
        h('p', { class: 'hint' }, 'Changes are kept on this computer at once and saved to GitHub after a 15-second pause (or press Ctrl+S). Every save is a version you can go back to.'))));
  }
  function exportJson() {
    download(new Blob([JSON.stringify(S.project, null, 1)], { type: 'application/json' }),
      ((S.project.number ? S.project.number + ' ' : '') + (S.project.name || 'project')).replace(/[\\/:*?"<>|]+/g, '_') + '.json');
  }
  function duplicateProject() {
    saveNow().then(function () {
      var p = clone(S.project); delete p.id; delete p.rev; p.name = (p.name || 'Project') + ' (copy)';
      return api('POST', '/api/projects', p);
    }).then(function (p) { location.hash = '#/p/' + p.id + '/info'; toast('Copy created'); })
      .catch(function (e) { toast(e.message, true); });
  }
  function deleteProject() {
    confirmBox('Delete project', 'Delete "' + (S.project.name || 'this project') + '"? It is moved to the deleted folder of the data repository, so it can be recovered from there.', 'Delete', true)
      .then(function (ok) {
        if (!ok) return;
        clearTimeout(S.saveTimer); S.dirty = false;
        var id = S.project.id;
        api('DELETE', '/api/projects/' + id).then(function () { dropDraft(id); S.project = null; S.projects = null; location.hash = '#/'; })
          .catch(function (e) { toast('Not deleted: ' + e.message, true); });
      });
  }
  function showHistory() {
    saveNow().then(function () { return api('GET', '/api/projects/' + S.project.id + '/history'); }).then(function (list) {
      var d = h('dialog', null, h('div', { class: 'dhead' }, 'Restore an earlier version'),
        h('div', { class: 'dbody' }, list.length ? list.map(function (v, i) {
          var nice = new Date(v.date).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
          return h('div', { class: 'row', style: { padding: '4px 0' } },
            h('span', { class: 'grow' }, nice, h('span', { class: 'muted small' }, '  ' + v.who + ' · ' + v.message.split('\n')[0])),
            i === 0 ? h('span', { class: 'muted small' }, 'current') : h('button', { class: 'btn sm', onclick: function () {
              api('GET', '/api/projects/' + S.project.id + '/history/' + v.key).then(function (old) {
                old.rev = S.project.rev; old.id = S.project.id; S.project = old; d.close();
                buildDatalists(); changed(true); saveNow(); toast('Restored the version from ' + nice);
              }).catch(function (e) { toast(e.message, true); });
            } }, 'Restore'));
        }) : h('p', { class: 'muted' }, 'No earlier versions yet.')),
        h('p', { class: 'hint', style: { padding: '0 18px' } }, 'Every save to GitHub is a version. Restoring saves the old version as a new one, so nothing is lost.'),
        h('div', { class: 'dfoot' }, h('button', { class: 'btn', onclick: function () { d.close(); } }, 'Close')));
      document.body.appendChild(d); d.addEventListener('close', function () { d.remove(); }); d.showModal();
    }).catch(function (e) { toast(e.message, true); });
  }


  // Items to review before an estimate is finalized (template behaviour kept on purpose).
  function finalizeChecks() {
    var p = S.project, items = [], tot = 0, who = [];
    S.result.assemblies.forEach(function (r, i) {
      var v = r.misc.OutofTown_Allowance;
      if (v) { tot += v; who.push(p.assemblies[i].name); }
    });
    if (tot) items.push(h('li', null, h('b', null, 'Out-of-town allowance ' + fmtM(tot) + ' is not in the Total Project Cost. '),
      'As in the template, it appears only on Job Cost line 01107 (assemblies: ' + who.join(', ') + '). ' +
      'Decide whether it should be added to the price before finalizing.'));
    return items.length ? h('div', { class: 'notice warn' }, h('b', null, 'Check before finalizing'), h('ul', null, items)) : null;
  }

  // ---------------------------------------------------------------- summary
  function summaryView() {
    var p = S.project;
    var R = function () { return S.result.summary; };
    var F = function (k) { return function () { return fmtM(R().fields[k]); }; };
    function line(cls, label, cost, co2, steel, onclick) {
      return h('tr', { class: cls + (onclick ? ' clickable' : ''), onclick: onclick || null }, h('td', null, label),
        h('td', { class: 'n' }, cost ? out(cost) : ''), h('td', { class: 'n' }, co2 ? out(co2) : ''), h('td', { class: 'n' }, steel ? out(steel) : ''));
    }
    var catRows = function (pre) {
      return E.CATS.map(function (c) {
        return line('l2', c.short, F(pre + '_Mat_' + c.key + '_Total'), function () { return fmtD(R().fields[pre + '_Mat_' + c.key + '_CarbTotal']); },
          function () { return fmtD(R().fields[pre + '_Mat_' + c.key + '_SteelTotal']); });
      });
    };
    var sumTable = h('table', { class: 'summary' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Total Cost (UGX)'), h('th', null, 'Carbon (kgCO2e)'), h('th', null, 'Raw Steel (kg)'))),
      h('tbody', null,
        line('grp', 'Total Materials', function () { return fmtM(R().totalMaterials); }, function () { return fmtD(R().totalMaterialsCo2); }, function () { return fmtD(R().totalSteel); }),
        line('l1', 'Manufacture Materials', F('MFR_Mat_Total'), function () { return fmtD(R().fields.MFR_Mat_CarbTotal); }, function () { return fmtD(R().fields.MFR_Mat_SteelTotal); }),
        catRows('MFR'), line('l2', 'Meals', F('MFR_Meals')),
        line('l1', 'Install Materials', F('INST_Mat_Total'), function () { return fmtD(R().fields.INST_Mat_CarbTotal); }, function () { return fmtD(R().fields.INST_Mat_SteelTotal); }),
        catRows('INST'), line('l2', 'Meals', F('INST_Meals')),
        line('', 'Manufacture Labor', F('MFR_Labor')),
        line('', 'Install Labor', F('INST_Labor')),
        line('', 'MFR Outsource - Subcontractor', F('MFR_Outsource')),
        line('', 'Install Outsource - Subcontractor', F('INST_Outsource')),
        h('tr', { class: 'sec' }, h('td', { colspan: 4 }, 'General Conditions')),
        line('l1', 'MFR Transportation', F('MFR_Transport'), function () { return fmtD(R().fields.MFR_Transport_Carb); }),
        line('l1', 'MFR Tools & Equipment', F('MFR_Tools')),
        line('l1', 'Install Transportation', F('INST_Tranport'), function () { return fmtD(R().fields.INST_Tranport_Carb); }),
        line('l1', 'Install Lodging', F('INST_Lodging')),
        line('l1', 'Install Tools & Equipment', F('INST_Tools')),
        line('l1', 'Direct OH Labor (Paid Staff)', F('OH_Labor_Paid')),
        line('l1', 'Direct OH Labor Sponsorship', F('OH_Labor_Sponsor')),
        line('l1', 'Direct OH Plant & Equipment Sponsorship', F('OH_Plant_Sponsor')),
        line('l1', 'Indirect OH Sponsorship', F('Indirect_OH_Sponsor')),
        line('tot', 'Total Project Cost', function () { return fmtM(R().total); }, function () { return fmtD(R().totalCo2); }),
        line('sub', 'Standard Market Rate (based on steel weight)', function () { return fmtM(R().marketRate); })));

    var asmRows = p.assemblies.map(function (a, i) {
      var A = function () { return S.result.assemblies[i].E; };
      return h('tr', { class: 'clickable', onclick: function () { location.hash = '#/p/' + p.id + '/a/' + a.id; } },
        h('td', null, h('b', null, a.name)), h('td', null, a.tag), h('td', null, a.description), h('td', { class: 'n' }, out(function () { return fmtQ(E.num(a.qty)); })),
        h('td', { class: 'n' }, out(function () { return fmtM(A().totalMat); })),
        h('td', { class: 'n' }, out(function () { return fmtM(A().mfrLabor + A().instLabor); })),
        h('td', { class: 'n' }, out(function () { return fmtM(A().mfrOutsource + A().instOutsource); })),
        h('td', { class: 'n' }, out(function () { return fmtM(A().totalNotSponsored); })),
        h('td', { class: 'n' }, out(function () { return fmtM(A().totalSponsored); })),
        h('td', { class: 'n' }, h('b', null, out(function () { return fmtM(A().total); }))),
        h('td', { class: 'n' }, out(function () { var t = S.result.summary.total; return t ? fmtPct(A().total / t) : ''; })));
    });

    return h('div', null,
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h1', null, (p.number ? p.number + ' ' : '') + (p.name || 'Untitled project')),
        h('div', { class: 'muted' }, 'Project summary — all amounts in UGX')),
        p.calcMode === 'original' ? h('span', { class: 'mode-pill' }, 'Matching original workbook') : null,
        h('button', { class: 'btn', onclick: function () { window.print(); } }, 'Print'),
        h('button', { class: 'btn', onclick: exportExcel }, 'Export to Excel')),
      h('div', { class: 'tiles' },
        h('div', { class: 'tile main' }, h('div', { class: 'k' }, 'Total project cost'), h('div', { class: 'v' }, out(function () { return fmtM0(R().total); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Materials'), h('div', { class: 'v' }, out(function () { return fmtM0(R().totalMaterials); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Labor'), h('div', { class: 'v' }, out(function () { return fmtM0(R().fields.MFR_Labor + R().fields.INST_Labor); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Sponsorship'), h('div', { class: 'v' }, out(function () { return fmtM0(R().fields.OH_Labor_Sponsor + R().fields.OH_Plant_Sponsor + R().fields.Indirect_OH_Sponsor); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Carbon (kgCO2e)'), h('div', { class: 'v' }, out(function () { return fmtM0(R().totalCo2); })))),
      finalizeChecks(),
      h('div', { class: 'card open' }, h('div', { class: 'body' }, sumTable)),
      h('div', { class: 'group-title' }, 'Assemblies'),
      h('div', { class: 'card open' }, h('div', { class: 'body' },
        h('table', { class: 'summary' },
          h('thead', null, h('tr', null, ['Assembly', 'Tag', 'Description', 'Qty', 'Materials', 'Labor', 'Outsource', 'Gen. Cond. & OH', 'Sponsorship', 'Total', 'Share'].map(function (x, i) { return h('th', { style: i < 3 ? { textAlign: 'left' } : null }, x); }))),
          h('tbody', null, asmRows.length ? asmRows : h('tr', null, h('td', { colspan: 11, class: 'muted' }, 'No assemblies yet.')))),
        h('div', { class: 'table-actions' }, h('button', { class: 'btn sm', onclick: addAssembly }, '+ New assembly')))));
  }

  // ---------------------------------------------------------------- report
  function reportView() {
    var showAll = localStorage.getItem('report:all') === '1';
    var jc = function () { return S.result.jobCost; };
    var lines = S.result.jobCost.lines;
    var tbody = h('tbody');
    lines.forEach(function (l, i) {
      if (l.type === 'materials') return;
      var cls = l.type === 'section' || l.type === 'header' ? 'section' : l.type === 'sum' || l.type === 'materialsTotal' ? 'sum' : l.type === 'blank' ? 'blank' : '';
      var tr = h('tr', { class: cls });
      tr.appendChild(h('td', null, l.label));
      tr.appendChild(h('td', { class: 'n' }, ''));
      tr.appendChild(h('td', { class: 'n' }, ''));
      tr.appendChild(h('td', { class: 'n' }, l.type === 'blank' || l.type === 'section' || l.type === 'header' ? '' :
        out(function () { var b = jc().lines[i].budget; return b === '-' ? '-' : fmtM(b); })));
      tbody.appendChild(tr);
    });
    S.result.jobCost.materials.forEach(function (m, i) {
      if (!showAll && !(typeof m.budget === 'number')) return;
      tbody.appendChild(h('tr', { class: (m.notInStandard ? 'flag' : '') + (typeof m.budget !== 'number' ? ' dash' : ''), title: m.notInStandard ? 'Not in Standard Material Costs' : null },
        h('td', null, m.label),
        h('td', { class: 'n' }, out(function () { return fmtQ(jc().materials[i].qty); })),
        h('td', { class: 'n' }, out(function () { var u = jc().materials[i].unitPrice; return typeof u === 'number' ? fmtD(u) : '-'; })),
        h('td', { class: 'n' }, out(function () { var b = jc().materials[i].budget; return b === '-' ? '-' : fmtM(b); }))));
    });
    var unl = S.result.jobCost.unlisted, unlKeys = Object.keys(unl);
    return h('div', null,
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h1', null, 'QTY Summary for Job Cost Report'),
        h('div', { class: 'muted' }, (S.project.number || 'Project ##') + ' ' + (S.project.name || '') + ' — Project Cost Worksheet')),
        h('label', { class: 'small row no-print', style: { gap: '6px' } }, h('input', { type: 'checkbox', checked: showAll, onchange: function (e) { localStorage.setItem('report:all', e.target.checked ? '1' : '0'); render(); } }), 'Show unused materials'),
        h('button', { class: 'btn', onclick: function () { window.print(); } }, 'Print'),
        h('button', { class: 'btn', onclick: exportExcel }, 'Export to Excel')),
      finalizeChecks(),
      unlKeys.length ? h('div', { class: 'notice warn' }, h('b', null, 'Labor with no line in this report'),
        h('div', null, 'The report only lists the labor codes printed on it (as the workbook does), so these amounts are not in any line above:'),
        h('ul', null, unlKeys.map(function (k) { return h('li', null, k + ': ' + fmtM(unl[k])); }))) : null,
      h('div', { class: 'card open' }, h('div', { class: 'body' },
        h('table', { class: 'report' },
          h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Orig Qty'), h('th', null, 'Orig Unit Price'), h('th', null, 'Orig Budget'))),
          tbody))),
      h('p', { class: 'hint' }, 'The Excel export also has the empty Variation, Revised, To Date and Completion columns of the workbook sheet.'));
  }

  // ================================================================ ASSEMBLY
  function assemblyView(a) {
    var p = S.project, std = p.standards;
    var ai = asmIndex(a.id);
    var AR = function () { return S.result.assemblies[ai]; };
    var Ef = function (k) { return function () { return fmtM(AR().E[k]); }; };
    var res = AR();
    var orig = p.calcMode === 'original';
    var K = function (s) { return a.id + '.' + s; };

    function rowsOf(key) { return a[key] = a[key] || []; }
    function del(key) { return function (i) { a[key].splice(i, 1); changed(true); }; }

    // --- header
    var header = h('div', null,
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('h1', null, a.name || '(no name)'), h('div', { class: 'muted' }, [a.tag, a.description].filter(Boolean).join(' — ') || 'Assembly')),
        orig ? h('span', { class: 'mode-pill', title: 'Project is set to match the original workbook, errors included' }, 'Matching original workbook') : null,
        h('button', { class: 'btn', onclick: function () { moveAsm(-1); } , title: 'Move up' }, '↑'),
        h('button', { class: 'btn', onclick: function () { moveAsm(1); }, title: 'Move down' }, '↓'),
        h('button', { class: 'btn', onclick: dupAsm }, 'Duplicate'),
        h('button', { class: 'btn danger', onclick: delAsm }, 'Delete')),
      h('div', { class: 'tiles' },
        h('div', { class: 'tile main' }, h('div', { class: 'k' }, 'Total assembly cost'), h('div', { class: 'v' }, out(function () { return fmtM0(AR().E.total); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Materials'), h('div', { class: 'v' }, out(function () { return fmtM0(AR().E.totalMat); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Labor'), h('div', { class: 'v' }, out(function () { return fmtM0(AR().E.mfrLabor + AR().E.instLabor); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Gen. Cond. & Direct OH'), h('div', { class: 'v' }, out(function () { return fmtM0(AR().E.totalNotSponsored); }))),
        h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Sponsorship'), h('div', { class: 'v' }, out(function () { return fmtM0(AR().E.totalSponsored); })))));

    function moveAsm(d) {
      var i = asmIndex(a.id), j = i + d;
      if (j < 0 || j >= p.assemblies.length) return;
      var t = p.assemblies[i]; p.assemblies[i] = p.assemblies[j]; p.assemblies[j] = t; changed(true);
    }
    function dupAsm() {
      var c = clone(a); c.id = E.uid(); c.name = uniqueName(a.name + ' copy');
      ['mfrMaterials', 'instMaterials', 'mfrLabor', 'instLabor', 'mfrOutsource', 'instOutsource', 'mfrTransport', 'mfrTools', 'instTransport', 'instLodging', 'instTools', 'ohLabor', 'ohSponsor', 'equipSponsor', 'indirectOH']
        .forEach(function (k) { (c[k] || []).forEach(function (r) { r.id = E.uid(); }); });
      p.assemblies.splice(asmIndex(a.id) + 1, 0, c);
      S.dirty = true; scheduleSave(); location.hash = '#/p/' + p.id + '/a/' + c.id;
    }
    function delAsm() {
      confirmBox('Delete assembly', 'Delete "' + a.name + '" and everything in it?', 'Delete', true).then(function (ok) {
        if (!ok) return;
        p.assemblies.splice(asmIndex(a.id), 1); S.dirty = true; scheduleSave();
        location.hash = '#/p/' + p.id;
      });
    }

    // --- warnings
    var warnBox = h('div');
    updaters.push(function () {
      var w = AR().warnings;
      warnBox.innerHTML = '';
      if (w.length) warnBox.appendChild(h('div', { class: 'notice warn' }, h('b', null, w.length + ' thing' + (w.length > 1 ? 's' : '') + ' to check'),
        h('ul', null, w.slice(0, 12).map(function (x) { return h('li', null, x.section + ' — ' + x.msg); }), w.length > 12 ? h('li', null, '… and ' + (w.length - 12) + ' more') : null)));
    });

    // --- info
    var info = card('info', 'Assembly information', null, h('div', { class: 'fields' },
      field('Assembly name', txtIn(a, 'name', { k: K('name'), onInput: function () { changed(); crumbs(); } })),
      field('Assembly tag', txtIn(a, 'tag', { k: K('tag') })),
      field('Assembly description', txtIn(a, 'description', { k: K('desc') }), 'span2'),
      field('Assembly qty', numIn(a, 'qty', { k: K('qty') })),
      field('km from suppliers to workshop', numIn(a, 'kmSupplier', { k: K('km1') })),
      field('km from workshop to jobsite', numIn(a, 'kmJobsite', { k: K('km2') }))));

    // --- assembly summary (cells B10:G42)
    function sl(cls, label, cost, co2, steel) {
      return h('tr', { class: cls }, h('td', null, label), h('td', { class: 'n' }, cost ? out(cost) : ''),
        h('td', { class: 'n' }, co2 ? out(co2) : ''), h('td', { class: 'n' }, steel ? out(steel) : ''));
    }
    function catLines(which) {
      return E.CATS.map(function (c) {
        return sl('l2', c.short, function () { return fmtM(AR().E[which][c.key].cost); }, function () { return fmtD(AR().E[which][c.key].co2); }, function () { return fmtD(AR().E[which][c.key].steel); });
      });
    }
    var summary = card('asmsum', 'Assembly summary', function () { return fmtM0(AR().E.total); }, h('table', { class: 'summary' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Total Cost'), h('th', null, 'kgCO2e'), h('th', null, 'Raw Steel (kg)'))),
      h('tbody', null,
        sl('grp', 'Total Materials', Ef('totalMat'), function () { return fmtD(AR().E.totalMatCo2); }, function () { return fmtD(AR().E.totalSteel); }),
        sl('l1', 'Manufacture Materials', Ef('mfrMat'), function () { return fmtD(AR().E.mfrMatCo2); }, function () { return fmtD(AR().E.mfrMatSteel); }),
        catLines('mfrCat'), sl('l2', 'Meals', Ef('mfrMeals')),
        sl('l1', 'Install Materials', Ef('instMat'), function () { return fmtD(AR().E.instMatCo2); }, function () { return fmtD(AR().E.instMatSteel); }),
        catLines('instCat'), sl('l2', 'Meals', Ef('instMeals')),
        sl('', 'Manufacture Labor', Ef('mfrLabor')),
        sl('', 'Install Labor', Ef('instLabor')),
        sl('', 'MFR Outsource - Subcontractor', Ef('mfrOutsource')),
        sl('', 'Install Outsource - Subcontractor', Ef('instOutsource')),
        h('tr', { class: 'sec' }, h('td', { colspan: 4 }, 'General Conditions')),
        sl('l1', 'MFR Transportation', Ef('mfrTransport'), function () { return fmtD(AR().E.mfrTransportCo2); }),
        sl('l1', 'MFR Tools & Equipment', Ef('mfrTools')),
        sl('l1', 'Install Transportation', Ef('instTransport'), function () { return fmtD(AR().E.instTransportCo2); }),
        sl('l1', 'Install Lodging', Ef('instLodging')),
        sl('l1', 'Install Tools & Equipment', Ef('instTools')),
        sl('l1', 'Direct OH Labor (Paid Staff)', Ef('ohLabor')),
        sl('sub', 'Total (not sponsored)', Ef('totalNotSponsored')),
        sl('l1', 'Direct OH Labor Sponsorship', Ef('ohSponsor')),
        sl('l1', 'Direct OH Plant & Equipment Sponsorship', Ef('equipSponsor')),
        sl('l1', 'Indirect OH Sponsorship', Ef('indirect')),
        sl('sub', 'Total (sponsored)', Ef('totalSponsored')),
        sl('tot', 'Total Assembly Cost', Ef('total'), function () { return fmtD(AR().E.totalCo2); }),
        sl('sub', 'Standard Market Cost (steel weight × rate)', Ef('marketCost')))), { open: false });

    // --- materials
    function materialsTable(key, label) {
      var rows = rowsOf(key);
      var cats = [''].concat(categoriesOf(std));
      var cols = [
        { label: 'Category', render: function (r) { return selIn(r, 'category', cats, { cls: 'mid', k: K(key + r.id + 'cat'), onChange: function () { r.subcategory = ''; changed(true); } }); } },
        { label: 'Subcategory', render: function (r) { return selIn(r, 'subcategory', [''].concat(subcategoriesOf(std, r.category)), { cls: 'mid', k: K(key + r.id + 'sub'), structural: true }); } },
        { label: 'Material', render: function (r) {
          var list = DL.sub[r.category + '|' + r.subcategory] || DL.cat[r.category] || DL.all;
          return txtIn(r, 'material', { cls: 'wide', list: list, k: K(key + r.id + 'mat'), placeholder: 'Type to search…', onChange: function (v) {
            var m = (std.materials || []).filter(function (x) { return x.material === v; })[0];
            if (m) { r.category = m.category; r.subcategory = m.subcategory; }
            changed(true);
          } });
        } },
        { label: 'Item Code', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].itemCode; }); } },
        { label: 'Qty/assy', n: 1, render: function (r) { return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].unit; }); } },
        { label: 'Total Qty', n: 1, title: 'Qty/assy × Assembly qty. Type a number to override.', render: function (r, i) {
          return numIn(r, 'totalQty', { cls: 'override', k: K(key + r.id + 'tq'), placeholder: function () { return fmtQ(E.num(r.qty) * E.num(a.qty)); } }); } },
        { label: 'Std Unit Cost', n: 1, ro: true, render: function (r, i) { return out(function () { var v = AR().rows[key][i].stdCost; return v == null ? '' : fmtD(v); }); } },
        { label: 'Unit Cost', n: 1, title: 'Standard unit cost unless you type a different one', render: function (r, i) {
          return numIn(r, 'unitCost', { cls: 'override', k: K(key + r.id + 'uc'), placeholder: function () { var v = AR().rows[key][i].stdCost; return v == null ? '' : fmtD(v); } }); } },
        { label: 'Total Cost', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].totalCost); })); } },
        { label: 'Cut/Bend?', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].cutBend; }); } },
        { label: 'Cuts/assy', n: 1, render: function (r) { return numIn(r, 'cuts', { k: K(key + r.id + 'cu') }); } },
        { label: 'Bends/assy', n: 1, render: function (r) { return numIn(r, 'bends', { k: K(key + r.id + 'be') }); } },
        { label: 'Steel kg/unit', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].steelPer); }); } },
        { label: 'Total Steel kg', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].steel); }); } },
        { label: 'kgCO2e/unit', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].co2Per); }); } },
        { label: 'Total kgCO2e', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].co2); }); } },
        { label: 'Notes', render: function (r) { return txtIn(r, 'notes', { cls: 'mid', k: K(key + r.id + 'no') }); } }
      ];
      return table(rows, cols, {
        onDelete: del(key), empty: 'No materials yet',
        rowClass: function (r, i) { return S.result.assemblies[ai].rows[key][i] && S.result.assemblies[ai].rows[key][i].missing ? 'missing' : ''; },
        onAdd: function () { rows.push({ id: E.uid(), category: '', subcategory: '', material: '', qty: null, unitCost: null, totalQty: null, cuts: null, bends: null, notes: '' }); changed(true); },
        addLabel: 'Add material',
        actions: h('span', { class: 'hint' }, 'Quantities accept arithmetic, e.g. ', h('code', null, '=2.337/6'), '. ', h('span', { class: 'override-legend' }, 'Brown'), ' = typed over the standard value.')
      });
    }
    function catTotals(which, mealsKey) {
      return h('div', { class: 'subtotals' }, E.CATS.map(function (c) {
        return h('span', { class: 's' }, h('span', { class: 'lbl' }, c.short), h('b', null, out(function () { return fmtM(AR().E[which][c.key].cost); })));
      }), h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Meals (from labor)'), h('b', null, out(function () { return fmtM(AR().E[mealsKey]); }))));
    }

    // --- labor
    function laborTable(key, isInst) {
      var rows = rowsOf(key);
      var descs = [''].concat((std.laborTypes || []).map(function (l) { return l.description; }));
      var crews = [{ value: '', label: '—' }].concat((std.crews || []).map(function (c) {
        var cr = S.result.index.crew[String(c.crew)] || { size: 0, composite: 0 };
        return { value: String(c.crew), label: c.crew + ' · ' + cr.size + ' ppl · ' + NF0.format(cr.composite) + '/hr' };
      }));
      var cols = [
        { label: 'Description', render: function (r) { return selIn(r, 'description', descs, { cls: 'wide', k: K(key + r.id + 'd') }); } },
        { label: 'Item', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].item; }); } },
        { label: 'Assembly Qty', n: 1, render: function (r) { return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].unit; }); } },
        { label: 'Crew', render: function (r) { return selIn(r, 'crew', crews, { cls: 'mid', k: K(key + r.id + 'c') }); } },
        { label: isInst ? 'Crew Days for each Assembly' : 'Crew Days per Assembly', n: 1, render: function (r) { return numIn(r, 'crewDays', { k: K(key + r.id + 'cd') }); } },
        { label: 'Total Mhr', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].mhr); }); } },
        { label: 'Rate/Hr', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].rate); }); } },
        { label: 'Total Labor', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } },
        { label: 'Total Crew Days', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].crewDays); }); } }
      ];
      var T = function () { return isInst ? AR().instLaborTotals : AR().mfrLaborTotals; };
      var pre = isInst ? 'inst' : 'mfr';
      var tot = h('div', { class: 'subtotals' },
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Total hours'), h('b', null, out(function () { return fmtD(T().hours); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Crew days'), h('b', null, out(function () { return fmtD(T().crewDays); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Labor'), h('b', null, out(function () { return fmtM(T().labor); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, '9920 Payroll service fee'), h('span', { class: 'inline-field' }, numIn(a, pre + 'PayrollPct', { pct: true, k: K(pre + 'pay') })), h('b', null, out(function () { return fmtM(T().payroll); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Labor & payroll'), h('b', null, out(function () { return fmtM(T().total); }))));
      var meals = h('div', { class: 'subtotals' },
        h('span', { class: 's' }, h('span', { class: 'lbl' }, (isInst ? '9910' : '9911') + ' Meals: cost/meal'), h('span', { class: 'inline-field' }, numIn(a, pre + 'MealCost', { k: K(pre + 'meal') }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, '# of meals (hours ÷ ' + (std.settings.hoursPerMeal || 9) + ')'), h('b', null, out(function () { return fmtD(T().meals); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Meal cost'), h('b', null, out(function () { return fmtM(T().mealCost); }))),
        h('span', { class: 'muted small' }, '(counted under ' + (isInst ? 'Install' : 'Manufacture') + ' Materials)'));
      var allow = isInst ? h('div', { class: 'subtotals' },
        h('span', { class: 's' }, h('span', { class: 'lbl' }, '9910 Out of town allowance: cost/week'), h('span', { class: 'inline-field' }, numIn(a, 'instAllowancePerWeek', { k: K('allow') }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, '# of weeks (hours ÷ ' + (std.settings.hoursPerWeek || 54) + ')'), h('b', null, out(function () { return fmtD(T().weeks); }))),
        h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Allowance'), h('b', null, out(function () { return fmtM(T().allowance); }))),
        h('span', { class: 'muted small' }, '(as in the workbook: shown on the Job Cost Report under 01107, not added to the assembly total — check before finalizing)')) : null;
      return h('div', null, table(rows, cols, {
        onDelete: del(key), empty: 'No labor yet',
        onAdd: function () { rows.push({ id: E.uid(), description: '', qty: a.qty, crew: '', crewDays: null }); changed(true); }, addLabel: 'Add labor'
      }), tot, meals, allow);
    }

    // --- outsource
    function outsourceTable(key, mkey) {
      var rows = rowsOf(key);
      var cols = [
        { label: 'Category', render: function (r) { return txtIn(r, 'category', { cls: 'mid', k: K(key + r.id + 'c') }); } },
        { label: 'Subcategory', render: function (r) { return txtIn(r, 'subcategory', { cls: 'wide', k: K(key + r.id + 's') }); } },
        { label: 'Qty/assembly', n: 1, render: function (r, i) {
          if (r.kind === 'cuts' || r.kind === 'bends') return out(function () { return fmtD(AR().rows[key][i].qtyPer); });
          return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', render: function (r) { return txtIn(r, 'unit', { k: K(key + r.id + 'u') }); } },
        { label: 'Total QTY', n: 1, title: 'Qty/assembly × Assembly qty. Type a number to override.', render: function (r, i) {
          return numIn(r, 'totalQty', { cls: 'override', k: K(key + r.id + 'tq'), placeholder: function () {
            var x = AR().rows[key][i]; return x.totalQtyOverridden ? '' : fmtQ(x.totalQty); } }); } },
        { label: 'Unit Cost', n: 1, render: function (r) { return numIn(r, 'unitCost', { k: K(key + r.id + 'uc') }); } },
        { label: 'Total Cost', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } }
      ];
      return table(rows, cols, {
        onDelete: del(key),
        onAdd: function () { rows.push({ id: E.uid(), kind: 'other', category: 'Other Subcontractor', subcategory: 'Other Subcontractor', qty: null, unit: 'LS', unitCost: 0, totalQty: null }); changed(true); },
        addLabel: 'Add subcontractor',
        actions: h('span', { class: 'hint' }, 'CUT and BEND quantities add up the Cuts/assy and Bends/assy of the ' + (mkey === 'mfrMaterials' ? 'Manufacture' : 'Install') + ' Materials above.')
      });
    }

    // --- general conditions tables
    function gcTable(key, cat, carbon, note) {
      var rows = rowsOf(key);
      var opts = gcOptions(std, cat);
      var cols = [
        { label: 'Item Code', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].itemCode; }); } },
        { label: 'Item Description', render: function (r) { return selIn(r, 'description', opts, { cls: 'wide', k: K(key + r.id + 'd'), structural: true }); } },
        { label: 'Qty', n: 1, render: function (r, i) {
          var g = res.rows[key][i];
          if (g && g.isPct) return h('span', { class: 'muted' }, '–');
          return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].unit; }); } },
        { label: 'Unit Cost', n: 1, render: function (r, i) {
          var g = res.rows[key][i], pct = g && g.isPct;
          return numIn(r, 'unitCost', { cls: 'override', pct: pct, k: K(key + r.id + 'uc'), placeholder: function () {
            var v = AR().rows[key][i].stdCost; return v == null ? '' : pct ? NF2.format(v * 100) : fmtD(v); } }); } },
        { label: 'Total Cost', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } }
      ];
      if (carbon) cols.push(
        { label: 'kgCO2e/km', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].co2Per); }); } },
        { label: 'Total kgCO2e', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].co2); }); } });
      return h('div', null, table(rows, cols, {
        onDelete: del(key), rowClass: function (r, i) { return res.rows[key][i] && res.rows[key][i].missing ? 'missing' : ''; },
        onAdd: function () { rows.push({ id: E.uid(), description: '', qty: null, unitCost: null }); changed(true); }, addLabel: 'Add item'
      }), note || null);
    }

    // --- direct OH
    function ohTable(key, cat) {
      var rows = rowsOf(key);
      var opts = gcOptions(std, cat);
      return table(rows, [
        { label: 'Item', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].item; }); } },
        { label: 'Description', render: function (r) { return selIn(r, 'description', opts, { cls: 'wide', k: K(key + r.id + 'd'), structural: true }); } },
        { label: 'Qty', n: 1, render: function (r) { return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].unit; }); } },
        { label: 'Mhr/Unit', n: 1, render: function (r) { return numIn(r, 'mhrPerUnit', { k: K(key + r.id + 'm') }); } },
        { label: 'Total Manhour', n: 1, ro: true, render: function (r, i) { return out(function () { return fmtD(AR().rows[key][i].mhr); }); } },
        { label: 'Rate/Hr', n: 1, render: function (r, i) { return numIn(r, 'rate', { cls: 'override', k: K(key + r.id + 'r'), placeholder: function () { var v = AR().rows[key][i].stdRate; return v == null ? '' : fmtD(v); } }); } },
        { label: 'Total Labor', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } }
      ], { onDelete: del(key), onAdd: function () { rows.push({ id: E.uid(), description: '', qty: null, mhrPerUnit: null, rate: null }); changed(true); }, addLabel: 'Add item' });
    }
    function equipTable() {
      var key = 'equipSponsor', rows = rowsOf(key);
      var opts = gcOptions(std, 'Direct OH Plant & Equipment Sponsorship');
      return table(rows, [
        { label: 'Item', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].item; }); } },
        { label: 'Description', render: function (r) { return selIn(r, 'description', opts, { cls: 'wide', k: K(key + r.id + 'd'), structural: true }); } },
        { label: 'Qty', n: 1, render: function (r) { return numIn(r, 'qty', { k: K(key + r.id + 'q') }); } },
        { label: 'Unit', ro: true, render: function (r, i) { return out(function () { return AR().rows[key][i].unit; }); } },
        { label: 'Unit Cost', n: 1, render: function (r, i) { return numIn(r, 'unitCost', { cls: 'override', k: K(key + r.id + 'uc'), placeholder: function () { var v = AR().rows[key][i].stdCost; return v == null ? '' : fmtD(v); } }); } },
        { label: 'Total Cost', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } }
      ], { onDelete: del(key), onAdd: function () { rows.push({ id: E.uid(), description: '', qty: null, unitCost: null }); changed(true); }, addLabel: 'Add equipment' });
    }
    function indirectTable() {
      var key = 'indirectOH', rows = rowsOf(key);
      return h('div', null,
        h('div', { class: 'subtotals', style: { marginTop: 0, marginBottom: '10px' } },
          h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Total direct cost (all assemblies)'), h('b', null, out(function () { return fmtM(AR().sections.directCost); }))),
          h('span', { class: 'muted small' }, '= materials + labor + outsource + general conditions + direct OH + direct OH sponsorship')),
        table(rows, [
          { label: 'Item Code', render: function (r) { return txtIn(r, 'code', { k: K(key + r.id + 'c') }); } },
          { label: 'Item Description', render: function (r) { return txtIn(r, 'description', { cls: 'wide', k: K(key + r.id + 'd') }); } },
          { label: '% of direct cost', n: 1, render: function (r) { return numIn(r, 'pct', { pct: true, k: K(key + r.id + 'p') }); } },
          { label: 'Total Cost (All Assemblies)', n: 1, render: function (r, i) { return h('b', null, out(function () { return fmtM(AR().rows[key][i].total); })); } }
        ], { onDelete: del(key), onAdd: function () { rows.push({ id: E.uid(), code: '', description: '', pct: 0 }); changed(true); }, addLabel: 'Add line' }),
        h('div', { class: 'subtotals' },
          h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Total indirect OH sponsorship'), h('b', null, out(function () { return fmtPct(AR().sections.indirectPct); })), h('b', null, out(function () { return fmtM(AR().sections.indirectRows); }))),
          h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Total indirect EMI office OH sponsorship'), h('span', { class: 'inline-field' }, numIn(a, 'emiOfficePct', { pct: true, k: K('emi') })), h('b', null, out(function () { return fmtM(AR().sections.emiOffice); }))),
          h('span', { class: 's' }, h('span', { class: 'lbl' }, 'Total sponsorship'), h('b', null, out(function () { return fmtM(AR().E.indirect); })))));
    }

    // --- misc totals
    var miscLabels = [
      ['Office_Supplies', '01101 Project Office Supplies'], ['Air_Time', '01102 Project Air Time for Cell Phones'], ['Mobile_Money', '01103 Project Mobile money charges'],
      ['Lodging', '01104 Project Lodging'], ['Transport_Personnel', '01105 Project Transportation - Personnel'], ['Trucking', '01106 Project Trucking'],
      ['OutofTown_Allowance', '01107 Project out of town living allowance'], ['Small_Tools', '01115 Project Small Tools'], ['Tool_Repair', '01116 Project Tool Repair'],
      ['PPE', '01117 Project PPE'], ['Fuel1', '01500 Project Equipment Fuel'], ['Fuel2', '01505 Project Equipment Fuel'], ['Crane_Rental', '01510 Project Contracted Crane Rental'],
      ['Equipment_Rental', '01520 Project Contracted Tool / Equipment Rental'], ['Equipment_Usage_Fee', '01530 Project EMI Tool/ Equipment Usage Fee']];
    var misc = h('div', { class: 'kv' }, miscLabels.map(function (m) {
      return [h('span', null, m[1]), h('span', { class: 'n' }, out(function () { return fmtM(AR().misc[m[0]]); }))];
    }));

    var instToolsNote = orig ? h('div', { class: 'notice warn' }, 'Matching the original workbook: the Install Tools & Equipment total below is the Manufacture tools total (',
      out(function () { return fmtM(AR().E.instTools); }), '), not these rows (', out(function () { return fmtM(AR().sections.instToolsOwnRows); }), ').') : null;

    return h('div', null, header, warnBox, info, summary,
      h('div', { class: 'group-title' }, 'Manufacture'),
      card('mfrMat', 'Manufacture Materials', Ef('mfrMat'), h('div', null, materialsTable('mfrMaterials'), catTotals('mfrCat', 'mfrMeals')), { totalLabel: 'incl. meals' }),
      card('mfrLab', 'Manufacture Labor', Ef('mfrLabor'), laborTable('mfrLabor', false), { totalLabel: 'incl. payroll fee' }),
      card('mfrOut', 'MFR Outsource - Subcontractor', Ef('mfrOutsource'), outsourceTable('mfrOutsource', 'mfrMaterials')),
      h('div', { class: 'group-title' }, 'Install'),
      card('instMat', 'Install Materials', Ef('instMat'), h('div', null, materialsTable('instMaterials'), catTotals('instCat', 'instMeals')), { totalLabel: 'incl. meals' }),
      card('instLab', 'Install Labor', Ef('instLabor'), laborTable('instLabor', true), { totalLabel: 'incl. payroll fee' }),
      card('instOut', 'Install Outsource - Subcontractor', Ef('instOutsource'), outsourceTable('instOutsource', 'instMaterials')),
      h('div', { class: 'group-title' }, 'General conditions'),
      card('mfrTrans', 'MFR Transportation', Ef('mfrTransport'), gcTable('mfrTransport', 'MFR Transport', true,
        h('p', { class: 'hint' }, 'Carbon uses the km distances in Assembly information.'))),
      card('mfrTools', 'MFR Tools & Equipment', Ef('mfrTools'), gcTable('mfrTools', 'MFR Tools and Equipment', false,
        h('p', { class: 'hint' }, '"% of Labor" rows use Manufacture labor & payroll; "% of Tools" rows use the Small Tool Purchase row.'))),
      card('instTrans', 'Install Transportation', Ef('instTransport'), gcTable('instTransport', 'Install Transport', true)),
      card('instLodg', 'Install Lodging', Ef('instLodging'), gcTable('instLodging', 'Install Lodging', false)),
      card('instTools', 'Install Tools & Equipment', Ef('instTools'), h('div', null, instToolsNote, gcTable('instTools', 'Install Tools and Equipment', false))),
      card('ohLab', 'Direct OH Labor (Paid Staff)', Ef('ohLabor'), ohTable('ohLabor', 'Direct OH Labor')),
      h('div', { class: 'group-title' }, 'Overhead sponsorship'),
      card('ohSpon', 'Direct OH Labor Sponsorship', Ef('ohSponsor'), ohTable('ohSponsor', 'Direct OH Sponsorship')),
      card('equip', 'Direct OH Plant & Equipment Sponsorship', Ef('equipSponsor'), equipTable()),
      card('indirect', 'Indirect OH Sponsorship', Ef('indirect'), indirectTable()),
      h('div', { class: 'group-title' }, 'Job cost codes'),
      card('misc', 'Misc Totals (General Conditions codes for the Job Cost Report)', null, misc, { open: false }));
  }

  // ================================================================ PRICE LISTS
  function pricesView(std, inProject) {
    var tab = localStorage.getItem('prices:tab') || 'rates';
    var onChange = inProject ? function (structural) { buildDatalists(); changed(structural); } :
      function (structural) { libChanged(); if (structural) render(); else recalcLib(); };
    var idx = function () { return E.buildIndex(std); };
    function setTab(t) { localStorage.setItem('prices:tab', t); render(); }
    var tabs = [['rates', 'Labor Rates'], ['crews', 'Crews'], ['types', 'Labor Types'], ['materials', 'Standard Material Costs'],
      ['gc', 'General Conditions'], ['defaults', 'New assembly defaults']];
    var body;
    var ch = function () { onChange(false); }, chS = function () { onChange(true); };
    var K = function (s) { return (inProject ? 'pp.' : 'lib.') + s; };

    if (tab === 'rates') {
      var positions = std.crewPositions || [];
      body = table(std.laborRates, [
        { label: '#', n: 1, render: function (r) { return numIn(r, 'id', { k: K('lr' + r.title + 'id'), onInput: ch }); } },
        { label: 'Labor Category Title', render: function (r) {
          var old = r.title;
          return txtIn(r, 'title', { cls: 'mid', k: K('lr' + old + 't'), onInput: function () { }, onChange: function (v) {
            // keep crews and general conditions pointing at the renamed title
            var i = positions.indexOf(old); if (i >= 0) positions[i] = v;
            (std.crews || []).forEach(function (c) { if (c.counts && old in c.counts) { c.counts[v] = c.counts[old]; delete c.counts[old]; } });
            (std.generalConditions || []).forEach(function (g) { if (g.position === old) g.position = v; });
            onChange(true);
          } }); } },
        { label: 'Monthly Gross', n: 1, render: function (r) { return numIn(r, 'monthlyGross', { k: K('lr' + r.title + 'g'), onInput: ch }); } },
        { label: 'Employer NSSF', n: 1, ro: true, render: function (r) { return out(function () { return fmtM(E.laborRateRow(r, std.settings).nssf); }); } },
        { label: 'Monthly Payroll Fee', n: 1, render: function (r) { return numIn(r, 'payrollFee', { k: K('lr' + r.title + 'f'), onInput: ch }); } },
        { label: 'Total Monthly Cost', n: 1, ro: true, render: function (r) { return out(function () { return fmtM(E.laborRateRow(r, std.settings).totalMonthly); }); } },
        { label: 'Work Days/Mo', n: 1, render: function (r) { return numIn(r, 'workDaysPerMonth', { k: K('lr' + r.title + 'w'), onInput: ch }); } },
        { label: 'Hours/day', n: 1, render: function (r) { return numIn(r, 'hoursPerDay', { k: K('lr' + r.title + 'h'), onInput: ch }); } },
        { label: 'Holiday PTO (days)', n: 1, render: function (r) { return numIn(r, 'holidayDays', { k: K('lr' + r.title + 'hd'), onInput: ch }); } },
        { label: 'PTO/Vac/Sick (days)', n: 1, render: function (r) { return numIn(r, 'ptoDays', { k: K('lr' + r.title + 'p'), onInput: ch }); } },
        { label: 'Billable Days/Mo', n: 1, ro: true, render: function (r) { return out(function () { return fmtD(E.laborRateRow(r, std.settings).billableDays); }); } },
        { label: 'Hourly Rate', n: 1, render: function (r) { return h('b', null, out(function () { return fmtD(E.laborRateRow(r, std.settings).hourly); })); } }
      ], { onDelete: function (i) { std.laborRates.splice(i, 1); chS(); },
           onAdd: function () { std.laborRates.push({ id: std.laborRates.length + 1, title: 'New position', monthlyGross: 0, payrollFee: 0, workDaysPerMonth: 20, hoursPerDay: 9, holidayDays: 0, ptoDays: 0 }); chS(); },
           addLabel: 'Add position', index: false,
           actions: h('span', { class: 'hint' }, 'Hourly rate = (gross + NSSF ' + fmtPct(std.settings.nssfPct) + ' + fee) ÷ billable days ÷ hours/day. Billable days = (work days × 12 − holidays − PTO) ÷ 12.') });
    } else if (tab === 'crews') {
      var pos = std.crewPositions || [];
      var titles = (std.laborRates || []).map(function (r) { return r.title; });
      body = h('div', null,
        table(std.crews, [{ label: 'Crew #', n: 1, render: function (c) { return numIn(c, 'crew', { k: K('cr' + c.crew), onInput: ch }); } }]
          .concat(pos.map(function (p, pi) {
            return { label: p, n: 1, render: function (c) { c.counts = c.counts || {}; return numIn(c.counts, p, { k: K('cr' + c.crew + p), onInput: ch }); } };
          }))
          .concat([
            { label: 'Crew Size', n: 1, ro: true, render: function (c) { return out(function () { return fmtD(idx().crew[String(c.crew)].size); }); } },
            { label: 'Crew hours/day', n: 1, ro: true, render: function (c) { return out(function () { return fmtD(idx().crew[String(c.crew)].hoursPerDay); }); } },
            { label: 'Composite Rate', n: 1, render: function (c) { return h('b', null, out(function () { return fmtD(idx().crew[String(c.crew)].composite); })); } }]),
          { index: false, onDelete: function (i) { std.crews.splice(i, 1); chS(); },
            onAdd: function () { var n = 1; std.crews.forEach(function (c) { n = Math.max(n, E.num(c.crew) + 1); }); var counts = {}; pos.forEach(function (p) { counts[p] = 0; }); std.crews.push({ crew: n, counts: counts }); chS(); },
            addLabel: 'Add crew' }),
        h('p', { class: 'hint' }, 'Crew hours/day = crew size × ' + (std.settings.crewHoursPerPerson || 9) + '. Composite rate = average hourly rate of the people in the crew.'),
        h('div', { class: 'row', style: { marginTop: '10px' } }, h('span', { class: 'small muted' }, 'Crew columns:'),
          pos.map(function (p, pi) {
            return selIn(pos, pi, titles, { onChange: function (v) {
              std.crews.forEach(function (c) { /* move counts to new title */ if (c.counts && p in c.counts && p !== v) { c.counts[v] = c.counts[p]; delete c.counts[p]; } });
              chS(); } });
          })));
    } else if (tab === 'types') {
      body = table(std.laborTypes, [
        { label: 'Item', render: function (r, i) { return txtIn(r, 'item', { k: K('lt' + i + 'i'), onInput: ch }); } },
        { label: 'Description', render: function (r, i) { return txtIn(r, 'description', { cls: 'wide', k: K('lt' + i + 'd'), onInput: ch }); } },
        { label: 'Unit', render: function (r, i) { return txtIn(r, 'unit', { k: K('lt' + i + 'u'), onInput: ch }); } },
        { label: 'Standard Crew Number', n: 1, render: function (r, i) { return numIn(r, 'standardCrew', { k: K('lt' + i + 'c'), onInput: ch }); } }
      ], { onDelete: function (i) { std.laborTypes.splice(i, 1); chS(); }, onAdd: function () { std.laborTypes.push({ item: '', description: '', unit: 'ea', standardCrew: null }); chS(); }, addLabel: 'Add labor type' });
    } else if (tab === 'materials') {
      var q = (S.matFilter || '').toLowerCase(), cf = S.matCat || '';
      var list = std.materials.filter(function (m) {
        return (!cf || m.category === cf) && (!q || (m.material + ' ' + m.subcategory + ' ' + m.itemCode).toLowerCase().indexOf(q) >= 0);
      });
      var cats = categoriesOf(std);
      var search = h('input', { type: 'search', placeholder: 'Search materials…', value: S.matFilter || '', style: { width: '280px', padding: '6px 8px', border: '1px solid var(--line)', borderRadius: '6px' } });
      search.addEventListener('input', function () { S.matFilter = search.value; clearTimeout(S._mf); S._mf = setTimeout(function () { render(); var el = document.querySelector('input[type=search]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 250); });
      var catSel = h('select', { style: { padding: '6px', border: '1px solid var(--line)', borderRadius: '6px' } }, h('option', { value: '' }, 'All categories'),
        cats.map(function (c) { return h('option', { value: c, selected: c === cf }, c); }));
      catSel.addEventListener('change', function () { S.matCat = catSel.value; render(); });
      var subList = h('datalist', { id: 'dl-subcats' }, subcategoriesOf(std).map(function (s) { return h('option', { value: s }); }));
      body = h('div', null, subList,
        h('div', { class: 'row', style: { marginBottom: '10px' } }, search, catSel, h('span', { class: 'muted small' }, list.length + ' of ' + std.materials.length + ' materials')),
        table(list, [
          { label: 'Category', render: function (m) { return selIn(m, 'category', cats, { k: K('m' + m.material + 'c'), onChange: chS }); } },
          { label: 'Subcategory', render: function (m) { return txtIn(m, 'subcategory', { cls: 'mid', list: 'dl-subcats', k: K('m' + m.material + 's'), onInput: ch }); } },
          { label: 'Item Code', render: function (m) { return txtIn(m, 'itemCode', { cls: 'mid', k: K('m' + m.material + 'i'), onInput: ch }); } },
          { label: 'Material', render: function (m) {
            var old = m.material;
            return txtIn(m, 'material', { cls: 'wide', k: K('m' + old + 'n'), onInput: function () { }, onChange: function (v) {
              if (inProject) S.project.assemblies.forEach(function (a) { (a.mfrMaterials || []).concat(a.instMaterials || []).forEach(function (r) { if (r.material === old) r.material = v; }); });
              onChange(true);
            } }); } },
          { label: 'Unit', render: function (m) { return txtIn(m, 'unit', { k: K('m' + m.material + 'u'), onInput: ch }); } },
          { label: 'Cut/Bend?', render: function (m) { return selIn(m, 'cutBend', ['', 'Yes', 'No'], { k: K('m' + m.material + 'cb'), onChange: ch }); } },
          { label: 'Unit Cost (UGX)', n: 1, render: function (m) { return numIn(m, 'unitCost', { k: K('m' + m.material + 'uc'), onInput: ch }); } },
          { label: 'Raw Steel kg/unit', n: 1, render: function (m) { return numIn(m, 'steelKg', { k: K('m' + m.material + 'st'), onInput: ch }); } },
          { label: 'kgCO2e/unit', n: 1, render: function (m) { return numIn(m, 'co2', { k: K('m' + m.material + 'co'), onInput: ch }); } },
          { label: 'Sources and Notes', render: function (m) { return txtIn(m, 'notes', { cls: 'mid', k: K('m' + m.material + 'no'), onInput: ch }); } }
        ], { onDelete: function (i) { std.materials.splice(std.materials.indexOf(list[i]), 1); chS(); },
             onAdd: function () { std.materials.push({ category: cf || E.CATS[0].name, subcategory: '', itemCode: '', material: 'New material ' + (std.materials.length + 1), unit: 'piece', cutBend: 'No', unitCost: 0, steelKg: 0, co2: 0, notes: '' }); S.matFilter = ''; chS(); },
             addLabel: 'Add material', empty: 'No materials match' }));
    } else if (tab === 'gc') {
      var gcCats = []; (std.generalConditions || []).forEach(function (g) { if (gcCats.indexOf(g.category) < 0) gcCats.push(g.category); });
      var posOpts = ['N/A'].concat((std.laborRates || []).map(function (r) { return r.title; }));
      body = h('div', null, table(std.generalConditions, [
        { label: 'Category', render: function (g, i) { return selIn(g, 'category', gcCats, { k: K('gc' + i + 'c'), onChange: chS }); } },
        { label: 'Item Code', render: function (g, i) { return txtIn(g, 'itemCode', { k: K('gc' + i + 'i'), onInput: ch }); } },
        { label: 'Item Description', render: function (g, i) {
          var old = g.description;
          return txtIn(g, 'description', { cls: 'wide', k: K('gc' + i + 'd'), onInput: function () { }, onChange: function (v) {
            if (inProject) S.project.assemblies.forEach(function (a) {
              ['mfrTransport', 'mfrTools', 'instTransport', 'instLodging', 'instTools', 'ohLabor', 'ohSponsor', 'equipSponsor'].forEach(function (k) { (a[k] || []).forEach(function (r) { if (r.description === old) r.description = v; }); });
            });
            onChange(true); } }); } },
        { label: 'Class Code', render: function (g, i) { return txtIn(g, 'classCode', { k: K('gc' + i + 'cc'), onInput: ch }); } },
        { label: 'Unit', render: function (g, i) { return txtIn(g, 'unit', { k: K('gc' + i + 'u'), onInput: ch }); } },
        { label: 'Position (labor rate)', render: function (g, i) { return selIn(g, 'position', posOpts, { k: K('gc' + i + 'p'), onChange: function (v) {
          if (v === 'N/A' || !v) { if (g.unitCost == null) g.unitCost = 0; } else g.unitCost = null; chS(); } }); } },
        { label: 'Unit Cost', n: 1, render: function (g, i) {
          if (g.unitCost === null || g.unitCost === undefined) return out(function () { return fmtD(E.gcUnitCost(g, idx())) + ' /hr'; }, 'muted');
          return numIn(g, 'unitCost', { k: K('gc' + i + 'uc'), pct: /^%/.test(g.unit), onInput: ch }); } },
        { label: 'kgCO2e per unit', n: 1, render: function (g, i) { return numIn(g, 'co2', { k: K('gc' + i + 'co'), onInput: ch }); } },
        { label: 'kgCO2e unit', render: function (g, i) { return txtIn(g, 'co2Unit', { k: K('gc' + i + 'cu'), onInput: ch }); } }
      ], { onDelete: function (i) { std.generalConditions.splice(i, 1); chS(); },
           onAdd: function () { std.generalConditions.push({ category: gcCats[0] || 'MFR Transport', itemCode: '', description: 'New item', classCode: '', unit: '', position: 'N/A', unitCost: 0, co2: 0, co2Unit: '' }); chS(); },
           addLabel: 'Add item' }),
        h('p', { class: 'hint' }, 'Items with a Position use that position\'s hourly rate from Labor Rates.'));
    } else {
      var t = std.assemblyTemplate = std.assemblyTemplate || E.newAssembly({});
      var S2 = std.settings;
      body = h('div', null,
        h('h3', null, 'Fees and allowances for new assemblies'),
        h('div', { class: 'fields', style: { marginTop: '10px' } },
          field('MFR payroll service fee (%)', numIn(t, 'mfrPayrollPct', { pct: true, k: K('d1'), onInput: ch })),
          field('MFR cost per meal', numIn(t, 'mfrMealCost', { k: K('d2'), onInput: ch })),
          field('Install payroll service fee (%)', numIn(t, 'instPayrollPct', { pct: true, k: K('d3'), onInput: ch })),
          field('Install cost per meal', numIn(t, 'instMealCost', { k: K('d4'), onInput: ch })),
          field('Out of town allowance per week', numIn(t, 'instAllowancePerWeek', { k: K('d5'), onInput: ch })),
          field('EMI office OH sponsorship (%)', numIn(t, 'emiOfficePct', { pct: true, k: K('d6'), onInput: ch }))),
        h('h3', { style: { marginTop: '22px' } }, 'Indirect OH sponsorship lines for new assemblies'),
        h('div', { style: { marginTop: '8px' } }, table(t.indirectOH = t.indirectOH || [], [
          { label: 'Item Code', render: function (r, i) { return txtIn(r, 'code', { k: K('di' + i + 'c'), onInput: ch }); } },
          { label: 'Item Description', render: function (r, i) { return txtIn(r, 'description', { cls: 'wide', k: K('di' + i + 'd'), onInput: ch }); } },
          { label: '% of direct cost', n: 1, render: function (r, i) { return numIn(r, 'pct', { pct: true, k: K('di' + i + 'p'), onInput: ch }); } }
        ], { onDelete: function (i) { t.indirectOH.splice(i, 1); chS(); }, onAdd: function () { t.indirectOH.push({ id: E.uid(), code: '', description: '', pct: 0 }); chS(); } })),
        h('h3', { style: { marginTop: '22px' } }, 'Rules used in the calculations'),
        h('div', { class: 'fields', style: { marginTop: '10px' } },
          field('Employer NSSF (% of gross)', numIn(S2, 'nssfPct', { pct: true, k: K('s1'), onInput: ch })),
          field('Crew hours per person per day', numIn(S2, 'crewHoursPerPerson', { k: K('s2'), onInput: ch })),
          field('Labor hours per meal', numIn(S2, 'hoursPerMeal', { k: K('s3'), onInput: ch })),
          field('Install hours per week (allowance)', numIn(S2, 'hoursPerWeek', { k: K('s4'), onInput: ch }))),
        h('p', { class: 'hint' }, 'New assemblies also start with the same General Conditions, Direct OH and outsource rows as the workbook\'s Assembly TEMPLATE sheet.'));
    }

    var top = inProject ?
      h('div', null,
        h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h1', null, 'Project price lists'),
          h('div', { class: 'muted' }, 'This project\'s own copy — changing it does not affect other projects.' + (std.source ? ' Came from: ' + std.source : ''))),
          h('button', { class: 'btn', onclick: function () {
            confirmBox('Replace with library price lists', 'Replace all of this project\'s price lists with the current library price lists? Unit costs and rates in every assembly will be recalculated.', 'Replace').then(function (ok) {
              if (!ok) return;
              api('GET', '/api/standards').then(function (lib) { S.library = lib; S.project.standards = clone(lib); buildDatalists(); changed(true); toast('Library price lists copied into this project'); });
            });
          } }, 'Use library price lists'),
          h('button', { class: 'btn', onclick: function () {
            confirmBox('Save to library', 'Make this project\'s price lists the library price lists used for new projects?', 'Save to library').then(function (ok) {
              if (!ok) return;
              api('PUT', '/api/standards', clone(S.project.standards)).then(function () { S.library = clone(S.project.standards); toast('Saved to library'); });
            });
          } }, 'Save to library'))) :
      h('div', null,
        h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h1', null, 'Price lists (library)'),
          h('div', { class: 'muted' }, 'Used for new projects. Each project keeps its own copy, so changes here never alter existing estimates.' + (std.source ? ' Came from: ' + std.source : ''))),
          h('button', { class: 'btn', onclick: function () {
            pickFile('.xlsm,.xlsx').then(function (f) {
              if (!f) return;
              return confirmBox('Load price lists from ' + f.name, 'Replace the library price lists with the ones in this workbook (Labor Rates and Crews, Standard Material Costs, General Conditions Standard, and the Assembly TEMPLATE defaults)?', 'Replace').then(function (ok) {
                if (!ok) return;
                return f.arrayBuffer().then(function (buf) { return api('POST', '/api/import?what=standards&filename=' + encodeURIComponent(f.name), buf, true); })
                  .then(function (std2) { S.library = std2; return api('PUT', '/api/standards', std2); }).then(function () { render(); toast('Price lists loaded from ' + f.name); });
              });
            }).catch(function (e) { toast(e.message, true); });
          } }, 'Load from a workbook…')));

    return h('div', { class: inProject ? '' : 'page' }, top,
      h('div', { class: 'tabs' }, tabs.map(function (t) { return h('button', { class: tab === t[0] ? 'on' : '', onclick: function () { setTab(t[0]); } }, t[1]); })),
      h('div', { class: 'card open' }, h('div', { class: 'body' }, body)));
  }
  function recalcLib() { updaters.forEach(function (u) { try { u(); } catch (e) { /* */ } }); }
  function libraryView() { return pricesView(S.library, false); }

  // ================================================================ EXCEL EXPORT
  function exportExcel() {
    var p = S.project, R = S.result, sm = R.summary, F = sm.fields;
    var sheets = [];
    var title = (p.number ? p.number + ' ' : '') + (p.name || '');
    function r0(v) { return typeof v === 'number' ? Math.round(v * 100) / 100 : v; }

    // Summary
    var rows = [[title + ' Summary'], [], ['', 'Total Cost (UGX)', 'Total Carbon (kgCO2e)', 'Total Raw Steel Weight (kg)']];
    var st = { 0: 'title', 2: 'header' };
    function add(label, c, co, s, style) { if (style) st[rows.length] = style; rows.push([label, r0(c), r0(co), r0(s)]); }
    add('Total Materials', sm.totalMaterials, sm.totalMaterialsCo2, sm.totalSteel, 'section');
    add('Manufacture Materials', F.MFR_Mat_Total, F.MFR_Mat_CarbTotal, F.MFR_Mat_SteelTotal);
    E.CATS.forEach(function (c) { add('    ' + c.name, F['MFR_Mat_' + c.key + '_Total'], F['MFR_Mat_' + c.key + '_CarbTotal'], F['MFR_Mat_' + c.key + '_SteelTotal']); });
    add('    Meals', F.MFR_Meals);
    add('Install Materials', F.INST_Mat_Total, F.INST_Mat_CarbTotal, F.INST_Mat_SteelTotal);
    E.CATS.forEach(function (c) { add('    ' + c.name, F['INST_Mat_' + c.key + '_Total'], F['INST_Mat_' + c.key + '_CarbTotal'], F['INST_Mat_' + c.key + '_SteelTotal']); });
    add('    Meals', F.INST_Meals);
    add('Manufacture Labor', F.MFR_Labor); add('Install Labor', F.INST_Labor);
    add('MFR Outsource - Subcontractor', F.MFR_Outsource); add('Install Outsource - Subcontractor', F.INST_Outsource);
    add('General Conditions', null, null, null, 'section');
    add('MFR Transportation', F.MFR_Transport, F.MFR_Transport_Carb); add('MFR Tools & Equipment', F.MFR_Tools);
    add('Install Transportation', F.INST_Tranport, F.INST_Tranport_Carb); add('Install Lodging', F.INST_Lodging);
    add('Install Tools & Equipment', F.INST_Tools); add('Direct OH Labor (Paid Staff)', F.OH_Labor_Paid);
    add('Direct OH Labor Sponsorship', F.OH_Labor_Sponsor); add('Direct OH Plant & Equipment Sponsorship', F.OH_Plant_Sponsor);
    add('Indirect OH Sponsorship', F.Indirect_OH_Sponsor);
    add('Total Project Cost', sm.total, sm.totalCo2, null, 'total');
    rows.push([]);
    add('Standard Market Rate (based on steel weight)', sm.marketRate);
    rows.push(['Standard market rate per kg steel', p.steelRate]);
    rows.push(['Calculation', p.calcMode === 'original' ? 'Matches original workbook' : 'Corrected formulas']);
    sheets.push({ name: 'Summary', rows: rows, styles: st, widths: [46, 18, 20, 22], formats: { 1: 'money', 2: 'dec', 3: 'dec' } });

    // Assemblies (Assembly Data Table)
    var fieldNames = R.assemblies.length ? Object.keys(R.assemblies[0].fields) : [];
    var arows = [['Assembly Name', 'Assembly Tag', 'Assembly Description', 'Assembly QTY'].concat(fieldNames)];
    p.assemblies.forEach(function (a, i) { arows.push([a.name, a.tag, a.description, E.num(a.qty)].concat(fieldNames.map(function (f) { return r0(R.assemblies[i].fields[f]); }))); });
    var af = {}; fieldNames.forEach(function (f, i) { af[i + 4] = 'money'; });
    sheets.push({ name: 'Assembly Data Table', rows: arows, styles: { 0: 'header' }, freeze: 'B2', widths: [18, 18, 28, 10], formats: af });

    // Job cost report
    var hdr = ['General Conditions', 'Orig Qty', 'Orig Unit Price', 'Orig Budget', 'Variation Qty', 'Variation Unit Price', 'Variation Budget', 'Revised Qty', 'Revised Unit Price', 'Revised Budget',
      'Qty To Date', 'Actual Unit Price', 'Cost To Date', 'Default Qty to Complete', 'Qty to Complete', 'Projected Qty', 'Unit Rate to Complete', 'Cost To Complete', 'Qty At Completion',
      'Unit Price at Completion', 'Cost At Completion', 'Projected Under/(Over) Budget'];
    var jrows = [[(p.number || 'Project ##') + ' ' + (p.name || '')], ['Project Cost Worksheet'], ['Date: ' + new Date().toISOString().slice(0, 10)], [], hdr];
    var jst = { 0: 'title', 4: 'header' };
    R.jobCost.lines.forEach(function (l) {
      if (l.type === 'header' || l.type === 'materials') return;
      if (l.type === 'section') jst[jrows.length] = 'section';
      if (l.type === 'sum' || l.type === 'materialsTotal') jst[jrows.length] = 'total';
      jrows.push(l.type === 'blank' ? [] : [l.label, null, null, r0(l.budget)]);
    });
    R.jobCost.materials.forEach(function (m) { jrows.push([m.label, r0(m.qty) || 0, typeof m.unitPrice === 'number' ? r0(m.unitPrice) : '-', r0(m.budget)]); });
    sheets.push({ name: 'QTY Summary for Job Cost', rows: jrows, styles: jst, widths: [60, 12, 14, 16].concat(hdr.slice(4).map(function () { return 13; })), freeze: 'B6', formats: { 1: 'qty', 2: 'dec', 3: 'money' } });

    // Line items
    var mrows = [['Assembly', 'Type', 'Category', 'Subcategory', 'Material', 'Item Code', 'Qty/Assy', 'Unit', 'Total Qty', 'Standard Unit Cost', 'Unit Cost', 'Total Cost', 'Cuts/Assembly', 'Bends/Assembly', 'Total Raw Steel (kg)', 'Total kgCO2e', 'Notes']];
    var lrows = [['Assembly', 'Type', 'Description', 'Item', 'Assembly Qty', 'Unit', 'Crew', 'Crew Days per Assembly', 'Total Mhr', 'Rate/Hr', 'Total Labor', 'Total Crew Days']];
    var grows = [['Assembly', 'Section', 'Item Code', 'Description', 'Qty', 'Unit', 'Unit Cost / Rate', 'Mhr/Unit', 'Total Cost']];
    p.assemblies.forEach(function (a, i) {
      var rr = R.assemblies[i].rows;
      [['MFR', 'mfrMaterials'], ['INST', 'instMaterials']].forEach(function (t) {
        (a[t[1]] || []).forEach(function (r, j) { var c = rr[t[1]][j]; mrows.push([a.name, t[0], c.category, r.subcategory, r.material, c.itemCode, r0(c.qtyPer), c.unit, r0(c.totalQty), r0(c.stdCost), r0(c.unitCost), r0(c.totalCost), c.cuts, c.bends, r0(c.steel), r0(c.co2), r.notes]); });
      });
      [['MFR', 'mfrLabor'], ['INST', 'instLabor']].forEach(function (t) {
        (a[t[1]] || []).forEach(function (r, j) { var c = rr[t[1]][j]; lrows.push([a.name, t[0], r.description, c.item, E.num(r.qty), c.unit, r.crew, E.num(r.crewDays), r0(c.mhr), r0(c.rate), r0(c.total), r0(c.crewDays)]); });
      });
      [['MFR Transportation', 'mfrTransport'], ['MFR Tools & Equipment', 'mfrTools'], ['Install Transportation', 'instTransport'], ['Install Lodging', 'instLodging'], ['Install Tools & Equipment', 'instTools']].forEach(function (t) {
        (a[t[1]] || []).forEach(function (r, j) { var c = rr[t[1]][j]; if (!c.total && !E.num(r.qty)) return; grows.push([a.name, t[0], c.itemCode, r.description, c.isPct ? null : E.num(r.qty), c.unit, r0(c.unitCost), null, r0(c.total)]); });
      });
      [['Direct OH Labor', 'ohLabor'], ['Direct OH Labor Sponsorship', 'ohSponsor']].forEach(function (t) {
        (a[t[1]] || []).forEach(function (r, j) { var c = rr[t[1]][j]; if (!c.total) return; grows.push([a.name, t[0], c.item, r.description, E.num(r.qty), c.unit, r0(c.rate), E.num(r.mhrPerUnit), r0(c.total)]); });
      });
      (a.equipSponsor || []).forEach(function (r, j) { var c = rr.equipSponsor[j]; if (!c.total) return; grows.push([a.name, 'Direct OH Plant & Equipment Sponsorship', c.item, r.description, E.num(r.qty), c.unit, r0(c.unitCost), null, r0(c.total)]); });
      (a.indirectOH || []).forEach(function (r, j) { var c = rr.indirectOH[j]; grows.push([a.name, 'Indirect OH Sponsorship', r.code, r.description, null, fmtPct(E.num(r.pct)), null, null, r0(c.total)]); });
      grows.push([a.name, 'Indirect OH Sponsorship', '', 'Indirect EMI office OH sponsorship', null, fmtPct(E.num(a.emiOfficePct)), null, null, r0(R.assemblies[i].sections.emiOffice)]);
    });
    sheets.push({ name: 'Materials', rows: mrows, styles: { 0: 'header' }, freeze: 'A2', widths: [14, 6, 24, 22, 50, 16, 9, 8, 10, 12, 12, 14, 8, 8, 10, 10, 20], formats: { 6: 'qty', 8: 'qty', 9: 'dec', 10: 'dec', 11: 'money', 14: 'dec', 15: 'dec' } });
    sheets.push({ name: 'Labor', rows: lrows, styles: { 0: 'header' }, freeze: 'A2', widths: [14, 6, 40, 10, 10, 8, 6, 10, 10, 10, 14, 10], formats: { 8: 'dec', 9: 'dec', 10: 'money', 11: 'dec' } });
    sheets.push({ name: 'General Conditions & OH', rows: grows, styles: { 0: 'header' }, freeze: 'A2', widths: [14, 30, 12, 44, 8, 12, 14, 9, 14], formats: { 6: 'dec', 8: 'money' } });

    var fname = (title.trim() || 'Estimate').replace(/[\\/:*?"<>|]+/g, '_') + ' - Estimate.xlsx';
    toast('Building Excel file…');
    api('POST', '/api/export-xlsx', { filename: fname, sheets: sheets }).then(function (blob) { download(blob, fname); toast('Excel file downloaded'); })
      .catch(function (e) { toast('Export failed: ' + e.message, true); });
  }

  // ================================================================ start
  document.addEventListener('keydown', function (e) {
    // Enter moves down a column in tables, like a spreadsheet
    if (e.key === 'Enter' && e.target.matches('table.grid input')) {
      var td = e.target.closest('td'), tr = td.parentElement, col = Array.prototype.indexOf.call(tr.children, td);
      var next = tr.nextElementSibling;
      while (next) { var cell = next.children[col]; var inp = cell && cell.querySelector('input,select'); if (inp) { inp.focus(); if (inp.select) inp.select(); break; } next = next.nextElementSibling; }
      e.preventDefault();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveNow(); saveLibrary(); }
  });
  document.getElementById('saveState').addEventListener('click', function () { S.saveError = null; saveNow(); saveLibrary(); });
  route();
})();
