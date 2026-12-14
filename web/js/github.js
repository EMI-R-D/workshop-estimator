/* Storage in a private GitHub repository, called straight from the browser with the user's own access token.
 *
 * Data repository layout:
 *   standards.json          library price lists (used for new projects)
 *   projects/<id>.json      one file per project
 *   deleted/<id>-<time>.json  deleted projects
 * Every save is a commit, so the repository history is the version history.
 *
 * Store.api(method, url, body) answers the same addresses the old local server did
 * (/api/projects, /api/standards, ...) so the rest of the app did not need to change. */
(function (root) {
  'use strict';
  var CFG_KEY = 'estimator:github';
  var META_KEY = 'estimator:meta';
  var API = 'https://api.github.com';
  var defaults = root.ESTIMATOR_CONFIG || {};
  var shas = {};        // path -> sha of the version this window last read or wrote

  function cfg() {
    var c = {};
    try { c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); } catch (e) { c = {}; }
    return {
      owner: c.owner || defaults.owner || '', repo: c.repo || defaults.repo || '',
      branch: c.branch || defaults.branch || 'main', token: c.token || ''
    };
  }
  function setCfg(c) { localStorage.setItem(CFG_KEY, JSON.stringify(c)); }
  function ready() { var c = cfg(); return !!(c.owner && c.repo && c.token); }
  function forget() { var c = cfg(); c.token = ''; setCfg(c); }

  function fail(status, msg) { var e = new Error(msg); e.status = status; return e; }

  function gh(method, path, body, c) {
    c = c || cfg();
    var opts = {
      method: method, cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + c.token, 'X-GitHub-Api-Version': '2022-11-28' }
    };
    if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    return fetch(API + path, opts).catch(function () {
      throw fail(0, 'Could not reach GitHub. Check the internet connection.');
    }).then(function (r) {
      if (r.ok) return r.status === 204 ? null : r.json();
      return r.json().catch(function () { return {}; }).then(function (j) {
        var m = j.message || r.statusText;
        if (r.status === 401) m = 'GitHub did not accept the access token (it may have expired). Open Settings to enter a new one.';
        else if (r.status === 403 && /rate limit/i.test(m)) m = 'GitHub rate limit reached. Try again in a few minutes.';
        else if (r.status === 403) m = 'The access token is not allowed to do this (' + m + '). It needs Contents: Read and write on ' + c.owner + '/' + c.repo + '.';
        throw fail(r.status, m);
      });
    });
  }
  function repoPath(c) { c = c || cfg(); return '/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo); }

  // UTF-8 safe base64
  function b64encode(str) {
    var bytes = new TextEncoder().encode(str), bin = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(bin);
  }
  function b64decode(b64) {
    var bin = atob(String(b64).replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // -> {sha, data} or null when the file does not exist
  function readFile(path, ref) {
    var c = cfg();
    return gh('GET', repoPath(c) + '/contents/' + path + '?ref=' + encodeURIComponent(ref || c.branch)).then(function (j) {
      if (Array.isArray(j)) throw fail(500, path + ' is a folder');
      if (j.encoding === 'base64' && j.content !== undefined && j.content !== '') return { sha: j.sha, text: b64decode(j.content) };
      // files over 1 MB come without content: fetch the blob
      return gh('GET', repoPath(c) + '/git/blobs/' + j.sha).then(function (b) { return { sha: j.sha, text: b64decode(b.content) }; });
    }).then(function (f) {
      if (!ref) shas[path] = f.sha;
      return { sha: f.sha, data: JSON.parse(f.text) };
    }).catch(function (e) { if (e.status === 404) return null; throw e; });
  }

  function writeFile(path, obj, message, opts) {
    var c = cfg(), body = { message: message, content: b64encode(JSON.stringify(obj, null, 1) + '\n'), branch: c.branch };
    var sha = opts && 'sha' in opts ? opts.sha : shas[path];
    if (sha) body.sha = sha;
    return gh('PUT', repoPath(c) + '/contents/' + path, body).then(function (j) {
      shas[path] = j.content.sha;
      return j.content.sha;
    }).catch(function (e) {
      if (e.status === 409 || (e.status === 422 && /sha/i.test(e.message))) {
        throw fail(409, 'Someone (or another window) saved a newer version of this. Reload to see it.');
      }
      throw e;
    });
  }
  function deleteFile(path, message) {
    var c = cfg();
    return gh('DELETE', repoPath(c) + '/contents/' + path, { message: message, sha: shas[path], branch: c.branch })
      .then(function () { delete shas[path]; });
  }
  function listDir(path) {
    var c = cfg();
    return gh('GET', repoPath(c) + '/contents/' + path + '?ref=' + encodeURIComponent(c.branch))
      .then(function (j) { return Array.isArray(j) ? j : []; })
      .catch(function (e) { if (e.status === 404) return []; throw e; });
  }

  // ------------------------------------------------------------ projects
  var ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  function pPath(id) { if (!ID_RE.test(id)) throw fail(400, 'Bad project id'); return 'projects/' + id + '.json'; }
  function label(p) { return ((p.number ? p.number + ' ' : '') + (p.name || 'project')).trim(); }
  function stamp(p) { p.updatedAt = new Date().toISOString(); }
  function forStorage(p) { var o = Object.assign({}, p); delete o.rev; return o; }

  function loadMeta() { try { return JSON.parse(localStorage.getItem(META_KEY) || '{}'); } catch (e) { return {}; } }
  function summary(p) {
    return { id: p.id, name: p.name || '', number: p.number || '', assemblies: (p.assemblies || []).length,
      total: p.cachedTotal == null ? null : p.cachedTotal, updated: p.updatedAt ? Date.parse(p.updatedAt) / 1000 : 0 };
  }
  function listProjects() {
    return listDir('projects').then(function (files) {
      var meta = loadMeta(), keep = {}, todo = files.filter(function (f) { return /\.json$/.test(f.name); });
      var out = [], i = 0;
      function next() {
        if (i >= todo.length) return Promise.resolve();
        var f = todo[i++];
        if (meta[f.sha]) { out.push(meta[f.sha]); keep[f.sha] = meta[f.sha]; return next(); }
        return readFile(f.path).then(function (r) {
          if (r) { var s = summary(r.data); s.id = f.name.replace(/\.json$/, ''); keep[f.sha] = s; out.push(s); }
        }).then(next);
      }
      return Promise.all([next(), next(), next(), next()]).then(function () {
        try { localStorage.setItem(META_KEY, JSON.stringify(keep)); } catch (e) { /* storage full: no cache */ }
        out.sort(function (a, b) { return b.updated - a.updated; });
        return out;
      });
    });
  }
  function getProject(id) {
    return readFile(pPath(id)).then(function (r) {
      if (!r) throw fail(404, 'Project not found');
      r.data.id = id; r.data.rev = r.sha;
      return r.data;
    });
  }
  function createProject(p, message) {
    p = Object.assign({}, p);
    p.id = root.Importer.newId(); stamp(p);
    return writeFile(pPath(p.id), forStorage(p), message || 'Create ' + label(p), { sha: null }).then(function (sha) { p.rev = sha; return p; });
  }
  function saveProject(id, p) {
    var path = pPath(id);
    if (!shas[path] && p.rev) shas[path] = p.rev;
    p.id = id; stamp(p);
    return writeFile(path, forStorage(p), 'Update ' + label(p)).then(function (sha) { return { ok: true, rev: sha, updatedAt: p.updatedAt }; });
  }
  function deleteProject(id) {
    var path = pPath(id);
    return readFile(path).then(function (r) {
      if (!r) return;
      var dest = 'deleted/' + id + '-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '.json';
      return writeFile(dest, r.data, 'Move ' + label(r.data) + ' to deleted', { sha: null })
        .then(function () { return deleteFile(path, 'Delete ' + label(r.data)); });
    }).then(function () { return { ok: true }; });
  }
  function history(id) {
    var c = cfg();
    return gh('GET', repoPath(c) + '/commits?path=' + encodeURIComponent(pPath(id)) + '&sha=' + encodeURIComponent(c.branch) + '&per_page=60')
      .then(function (list) {
        return list.map(function (x) {
          return { key: x.sha, date: x.commit.author.date, who: (x.author && x.author.login) || x.commit.author.name, message: x.commit.message };
        });
      });
  }
  function historyItem(id, sha) {
    return readFile(pPath(id), sha).then(function (r) { if (!r) throw fail(404, 'That version was not found'); return r.data; });
  }

  // ------------------------------------------------------------ import / export (done in the browser)
  function importWorkbook(buf, filename, what) {
    return root.Importer.readWorkbook(buf).then(function (proj) {
      proj.standards.source = filename;
      if (what === 'standards') return proj.standards;
      proj.importedFrom = filename;
      if (!proj.name) proj.name = filename.replace(/\.[^.]+$/, '');
      return createProject(proj, 'Import ' + filename);
    });
  }

  // ------------------------------------------------------------ router
  function api(method, url, body) {
    var u = new URL(url, location.href), parts = u.pathname.replace(/^.*\/api\//, 'api/').split('/'), q = u.searchParams;
    var p = Promise.resolve();
    return p.then(function () {
      if (parts[0] !== 'api') throw fail(404, 'Unknown address');
      var a = parts[1], id = parts[2];
      if (a === 'standards') {
        if (method === 'GET') return readFile('standards.json').then(function (r) { return r ? r.data : null; });
        if (method === 'PUT') return writeFile('standards.json', body, 'Update library price lists').then(function () { return { ok: true }; });
      }
      if (a === 'projects') {
        if (!id && method === 'GET') return listProjects();
        if (!id && method === 'POST') return createProject(body);
        if (id && parts[3] === 'history') return parts[4] ? historyItem(id, parts[4]) : history(id);
        if (id && method === 'GET') return getProject(id);
        if (id && method === 'PUT') return saveProject(id, body);
        if (id && method === 'DELETE') return deleteProject(id);
      }
      if (a === 'import' && method === 'POST') return importWorkbook(body, q.get('filename') || 'workbook.xlsm', q.get('what') || 'project');
      if (a === 'export-xlsx' && method === 'POST') return root.Xlsx.write(body);
      throw fail(404, 'Unknown address');
    });
  }

  // Checks a configuration before it is saved. -> Promise<{ok, message, login}>
  function test(c) {
    return gh('GET', '/user', undefined, c).then(function (u) {
      return gh('GET', repoPath(c), undefined, c).then(function (repo) {
        if (!repo.permissions || !repo.permissions.push) throw fail(403, 'The token can read ' + c.owner + '/' + c.repo + ' but not save to it. Give it Contents: Read and write.');
        return { ok: true, login: u.login, private: repo.private, branch: repo.default_branch };
      });
    }).catch(function (e) {
      if (e.status === 404) e.message = 'Repository ' + c.owner + '/' + c.repo + ' was not found, or the token has no access to it.';
      throw e;
    });
  }

  root.Store = { api: api, ready: ready, cfg: cfg, setCfg: setCfg, forget: forget, test: test };
})(window);
