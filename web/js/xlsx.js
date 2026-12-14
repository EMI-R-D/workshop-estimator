/* Minimal .xlsx/.xlsm reader and writer for the browser (no libraries).
 * Reading:  Xlsx.read(arrayBuffer) -> workbook with sheets, cells (formula + cached value) and tables.
 * Writing:  Xlsx.write(spec) -> Blob (spec format documented at write()).
 * Uses the browser's built-in DecompressionStream / CompressionStream for zip data. */
(function (root) {
  'use strict';
  var NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var NS_PR = 'http://schemas.openxmlformats.org/package/2006/relationships';

  // ------------------------------------------------------------------ zip
  function u16(d, o) { return d[o] | (d[o + 1] << 8); }
  function u32(d, o) { return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0; }

  function streamBytes(u8, transform) {
    var s = new Blob([u8]).stream().pipeThrough(transform);
    return new Response(s).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  function unzip(buf) {
    var d = new Uint8Array(buf), eocd = -1;
    for (var i = d.length - 22; i >= Math.max(0, d.length - 65558); i--) {
      if (u32(d, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This file is not an Excel workbook (.xlsx / .xlsm).');
    var count = u16(d, eocd + 10), off = u32(d, eocd + 16), files = {};
    for (var n = 0; n < count; n++) {
      if (u32(d, off) !== 0x02014b50) throw new Error('The workbook file is damaged.');
      var method = u16(d, off + 10), csize = u32(d, off + 20), nlen = u16(d, off + 28),
        elen = u16(d, off + 30), clen = u16(d, off + 32), loff = u32(d, off + 42);
      var name = new TextDecoder().decode(d.subarray(off + 46, off + 46 + nlen));
      files[name] = { method: method, csize: csize, loff: loff };
      off += 46 + nlen + elen + clen;
    }
    return {
      has: function (name) { return !!files[name]; },
      bytes: function (name) {
        var f = files[name];
        if (!f) return Promise.resolve(null);
        var start = f.loff + 30 + u16(d, f.loff + 26) + u16(d, f.loff + 28);
        var raw = d.subarray(start, start + f.csize);
        if (f.method === 0) return Promise.resolve(raw);
        if (f.method === 8) return streamBytes(raw, new DecompressionStream('deflate-raw'));
        return Promise.reject(new Error('Unsupported compression in workbook'));
      },
      text: function (name) {
        return this.bytes(name).then(function (b) { return b ? new TextDecoder().decode(b) : null; });
      }
    };
  }

  var CRC_T = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(d) { var c = 0xffffffff; for (var i = 0; i < d.length; i++) c = CRC_T[(c ^ d[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

  // files: [{name, data: string}] -> Promise<Blob>
  function zip(files) {
    var enc = new TextEncoder();
    return Promise.all(files.map(function (f) {
      var raw = enc.encode(f.data);
      return streamBytes(raw, new CompressionStream('deflate-raw')).then(function (c) {
        return { name: enc.encode(f.name), raw: raw, comp: c, crc: crc32(raw) };
      });
    })).then(function (items) {
      var parts = [], central = [], off = 0;
      function hdr(size) { return new DataView(new ArrayBuffer(size)); }
      items.forEach(function (it) {
        var h = hdr(30);
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 8, true);
        h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, it.crc, true);
        h.setUint32(18, it.comp.length, true); h.setUint32(22, it.raw.length, true); h.setUint16(26, it.name.length, true);
        parts.push(h.buffer, it.name, it.comp);
        var c = hdr(46);
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
        c.setUint16(10, 8, true); c.setUint16(14, 0x21, true); c.setUint32(16, it.crc, true);
        c.setUint32(20, it.comp.length, true); c.setUint32(24, it.raw.length, true); c.setUint16(28, it.name.length, true);
        c.setUint32(42, off, true);
        central.push(c.buffer, it.name);
        off += 30 + it.name.length + it.comp.length;
      });
      var csize = central.reduce(function (s, x) { return s + (x.byteLength || x.length); }, 0);
      var e = hdr(22);
      e.setUint32(0, 0x06054b50, true); e.setUint16(8, items.length, true); e.setUint16(10, items.length, true);
      e.setUint32(12, csize, true); e.setUint32(16, off, true);
      return new Blob(parts.concat(central, [e.buffer]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    });
  }

  // ------------------------------------------------------------------ cell refs
  function colNum(col) { var n = 0; for (var i = 0; i < col.length; i++) n = n * 26 + col.charCodeAt(i) - 64; return n; }
  function colName(n) { var s = ''; while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
  function splitRef(ref) { var m = /^([A-Z]+)(\d+)$/.exec(ref); return m ? { col: colNum(m[1]), row: +m[2] } : null; }

  // Shifts the relative A1 references of a shared formula from its master cell to another cell
  // (what Excel / openpyxl do for cells that share one formula).
  function translateFormula(formula, fromRef, toRef) {
    var a = splitRef(fromRef), b = splitRef(toRef);
    if (!a || !b) return formula;
    var dr = b.row - a.row, dc = b.col - a.col;
    if (!dr && !dc) return formula;
    var out = '', i = 0, n = formula.length;
    while (i < n) {
      var ch = formula[i];
      if (ch === '"') { var j = formula.indexOf('"', i + 1); while (j >= 0 && formula[j + 1] === '"') j = formula.indexOf('"', j + 2); j = j < 0 ? n : j + 1; out += formula.slice(i, j); i = j; continue; }
      if (ch === "'") { var k = formula.indexOf("'", i + 1); while (k >= 0 && formula[k + 1] === "'") k = formula.indexOf("'", k + 2); k = k < 0 ? n : k + 1; out += formula.slice(i, k); i = k; continue; }
      if (ch === '[') { var depth = 0, m = i; for (; m < n; m++) { if (formula[m] === '[') depth++; else if (formula[m] === ']') { depth--; if (!depth) break; } } out += formula.slice(i, m + 1); i = m + 1; continue; }
      var prev = i ? formula[i - 1] : '';
      if (!/[A-Za-z0-9_.]/.test(prev)) {
        var mm = /^(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/.exec(formula.slice(i, i + 16));
        if (mm) {
          var c = colNum(mm[2]), r = +mm[4];
          if (!mm[1]) c += dc;
          if (!mm[3]) r += dr;
          out += mm[1] + colName(c) + mm[3] + r; i += mm[0].length; continue;
        }
        var mc = /^(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![A-Za-z0-9_(])/.exec(formula.slice(i, i + 12));
        if (mc) {
          out += mc[1] + colName(colNum(mc[2]) + (mc[1] ? 0 : dc)) + ':' + mc[3] + colName(colNum(mc[4]) + (mc[3] ? 0 : dc));
          i += mc[0].length; continue;
        }
      }
      out += ch; i++;
    }
    return out;
  }

  // ------------------------------------------------------------------ read
  function parseXml(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('The workbook file is damaged (bad XML).');
    return doc;
  }
  function kids(el, name) { var out = []; for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) out.push(c); return out; }
  function kid(el, name) { for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) return c; return null; }
  function textOf(el) {
    // shared / inline strings: all <t> except phonetic runs
    var s = '';
    (function walk(e) { for (var c = e.firstElementChild; c; c = c.nextElementSibling) { if (c.localName === 'rPh') continue; if (c.localName === 't') s += c.textContent; else walk(c); } })(el);
    return s;
  }
  function resolve(base, target) {
    if (target[0] === '/') return target.slice(1);
    var parts = base.split('/'); parts.pop();
    target.split('/').forEach(function (p) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); });
    return parts.join('/');
  }
  function rels(z, partName) {
    var i = partName.lastIndexOf('/');
    var relName = partName.slice(0, i) + '/_rels/' + partName.slice(i + 1) + '.rels';
    return z.text(relName).then(function (t) {
      var map = {};
      if (!t) return map;
      Array.prototype.forEach.call(parseXml(t).getElementsByTagNameNS(NS_PR, 'Relationship'), function (r) {
        map[r.getAttribute('Id')] = { type: r.getAttribute('Type'), target: resolve(partName, r.getAttribute('Target')), mode: r.getAttribute('TargetMode') };
      });
      return map;
    });
  }

  function Sheet(name) { this.title = name; this.f = {}; this.v = {}; this.tables = []; }
  // formula view (like openpyxl's default): '=...' for formulas, the typed value otherwise
  Sheet.prototype.raw = function (addr) { var x = this.f[addr]; return x === undefined ? null : x; };
  // cached-value view (like openpyxl's data_only=True)
  Sheet.prototype.val = function (addr) { var x = this.v[addr]; return x === undefined ? null : x; };

  function readSheet(xml, sheet, shared) {
    var doc = parseXml(xml), masters = {};
    var cells = doc.getElementsByTagNameNS(NS, 'c');
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i], r = c.getAttribute('r'), t = c.getAttribute('t') || 'n';
      if (!r) continue;
      var vEl = kid(c, 'v'), fEl = kid(c, 'f'), v = null;
      if (t === 'inlineStr') { var is = kid(c, 'is'); v = is ? textOf(is) : null; }
      else if (vEl) {
        var s = vEl.textContent;
        if (t === 's') v = shared[+s];
        else if (t === 'str' || t === 'e') v = s;
        else if (t === 'b') v = s === '1';
        else v = s === '' ? null : Number(s);
      }
      if (v !== null) sheet.v[r] = v;
      if (fEl) {
        var ft = fEl.getAttribute('t'), txt = '=' + (fEl.textContent || ''), f;
        if (ft === 'array') f = '=' + txt;   // openpyxl ArrayFormula text, read back with one more '='
        else if (ft === 'shared') {
          var si = fEl.getAttribute('si');
          if (masters[si]) f = '=' + translateFormula(masters[si].text, masters[si].ref, r);
          else { f = txt; if (fEl.textContent) masters[si] = { text: fEl.textContent, ref: r }; }
        } else f = txt;
        sheet.f[r] = f;
      } else if (v !== null && t !== 'e') sheet.f[r] = v;
      else if (t === 'e' && v !== null) sheet.f[r] = v;
    }
    return doc;
  }

  function read(buf) {
    var z = unzip(buf), wbPath = 'xl/workbook.xml';
    return Promise.all([z.text(wbPath), rels(z, wbPath), z.text('xl/sharedStrings.xml')]).then(function (res) {
      if (!res[0]) throw new Error('This file is not an Excel workbook (.xlsx / .xlsm).');
      var wbDoc = parseXml(res[0]), wbRels = res[1], shared = [];
      if (res[2]) Array.prototype.forEach.call(parseXml(res[2]).getElementsByTagNameNS(NS, 'si'), function (si) { shared.push(textOf(si)); });
      var list = Array.prototype.map.call(wbDoc.getElementsByTagNameNS(NS, 'sheet'), function (s) {
        var rel = wbRels[s.getAttributeNS(NS_R, 'id') || s.getAttribute('r:id')];
        return { name: s.getAttribute('name'), rel: rel };
      }).filter(function (s) { return s.rel && /\/worksheet$/.test(s.rel.type); });
      var wb = { sheetnames: list.map(function (s) { return s.name; }), sheets: {} };
      // one sheet at a time keeps memory use down on big workbooks
      return list.reduce(function (chain, s) {
        return chain.then(function () {
          return Promise.all([z.text(s.rel.target), rels(z, s.rel.target)]).then(function (r2) {
            var sheet = new Sheet(s.name);
            var doc = readSheet(r2[0], sheet, shared);
            var parts = doc.getElementsByTagNameNS(NS, 'tablePart');
            return Promise.all(Array.prototype.map.call(parts, function (tp) {
              var rel = r2[1][tp.getAttributeNS(NS_R, 'id') || tp.getAttribute('r:id')];
              return rel ? z.text(rel.target) : null;
            })).then(function (tables) {
              tables.forEach(function (tx) {
                if (!tx) return;
                var t = parseXml(tx).documentElement;
                sheet.tables.push({ name: t.getAttribute('name') || t.getAttribute('displayName'), ref: t.getAttribute('ref') });
              });
              wb.sheets[s.name] = sheet;
            });
          });
        });
      }, Promise.resolve()).then(function () { return wb; });
    });
  }

  // ------------------------------------------------------------------ write
  function xesc(s) {
    return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  var STYLES = [null, 'header', 'title', 'section', 'total'];
  var FMTS = [null, 'money', 'qty', 'pct', 'dec'];
  function stylesXml() {
    var numFmts = '<numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0;-#,##0;&quot;-&quot;"/>' +
      '<numFmt numFmtId="165" formatCode="#,##0.###;-#,##0.###;&quot;-&quot;"/><numFmt numFmtId="166" formatCode="0.00%"/>' +
      '<numFmt numFmtId="167" formatCode="#,##0.00"/></numFmts>';
    var fonts = '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="14"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>';
    function fill(rgb) { return '<fill><patternFill patternType="solid"><fgColor rgb="FF' + rgb + '"/><bgColor indexed="64"/></patternFill></fill>'; }
    var fills = '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      fill('1F4E5A') + fill('E3EEF0') + fill('F3F3F3') + '</fills>';
    var borders = '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left/><right/><top style="thin"><color rgb="FFBBBBBB"/></top><bottom/><diagonal/></border></borders>';
    var xfs = [];
    STYLES.forEach(function (st) {
      FMTS.forEach(function (fm) {
        var font = { header: 1, title: 2, section: 3, total: 3 }[st] || 0;
        var fl = { header: 2, section: 3, total: 4 }[st] || 0;
        var bd = st === 'total' ? 1 : 0;
        var nf = fm && st !== 'header' ? { money: 164, qty: 165, pct: 166, dec: 167 }[fm] : 0;
        var x = '<xf numFmtId="' + nf + '" fontId="' + font + '" fillId="' + fl + '" borderId="' + bd + '" xfId="0"' +
          (nf ? ' applyNumberFormat="1"' : '') + (font ? ' applyFont="1"' : '') + (fl ? ' applyFill="1"' : '') + (bd ? ' applyBorder="1"' : '');
        x += st === 'header' ? ' applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' : '/>';
        xfs.push(x);
      });
    });
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="' + NS + '">' + numFmts + fonts + fills + borders +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="' + xfs.length + '">' + xfs.join('') + '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }
  function sheetXml(sh) {
    var styles = sh.styles || {}, formats = sh.formats || {}, rows = sh.rows || [];
    var out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="' + NS + '" xmlns:r="' + NS_R + '">'];
    if (sh.freeze) {
      var p = splitRef(sh.freeze), xs = p.col - 1, ys = p.row - 1;
      var pane = (xs && ys) ? 'bottomRight' : ys ? 'bottomLeft' : 'topRight';
      out.push('<sheetViews><sheetView workbookViewId="0"><pane' + (xs ? ' xSplit="' + xs + '"' : '') + (ys ? ' ySplit="' + ys + '"' : '') +
        ' topLeftCell="' + sh.freeze + '" activePane="' + pane + '" state="frozen"/></sheetView></sheetViews>');
    }
    if (sh.widths && sh.widths.length) {
      out.push('<cols>' + sh.widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols>');
    }
    out.push('<sheetData>');
    rows.forEach(function (row, ri) {
      var st = STYLES.indexOf(styles[ri] || null); if (st < 0) st = 0;
      var cells = [];
      (row || []).forEach(function (v, ci) {
        var ref = colName(ci + 1) + (ri + 1);
        var fm = FMTS.indexOf(formats[ci] || null); if (fm < 0) fm = 0;
        if (v === null || v === undefined || v === '') { if (st) cells.push('<c r="' + ref + '" s="' + (st * 5) + '"/>'); return; }
        if (typeof v === 'number') {
          if (!isFinite(v)) return;
          cells.push('<c r="' + ref + '" s="' + (st * 5 + fm) + '"><v>' + v + '</v></c>');
        } else if (typeof v === 'boolean') {
          cells.push('<c r="' + ref + '" s="' + (st * 5) + '" t="b"><v>' + (v ? 1 : 0) + '</v></c>');
        } else {
          cells.push('<c r="' + ref + '" s="' + (st * 5) + '" t="inlineStr"><is><t xml:space="preserve">' + xesc(v) + '</t></is></c>');
        }
      });
      out.push('<row r="' + (ri + 1) + '">' + cells.join('') + '</row>');
    });
    out.push('</sheetData></worksheet>');
    return out.join('');
  }

  /* spec = {sheets: [{name, rows: [[cell...]], widths: [...], freeze: 'B2',
   *                    styles: {rowIndex: 'header'|'title'|'section'|'total'},
   *                    formats: {colIndex: 'money'|'qty'|'pct'|'dec'}}]} */
  function write(spec) {
    var used = {}, sheets = (spec.sheets || []).map(function (sh) {
      var name = String(sh.name || 'Sheet').replace(/[\[\]:*?\/\\]/g, '_').slice(0, 31), base = name, i = 2;
      while (used[name.toLowerCase()]) { name = (base.slice(0, 28) + ' ' + i).slice(0, 31); i++; }
      used[name.toLowerCase()] = 1;
      return { name: name, sh: sh };
    });
    var files = [];
    files.push({ name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '</Types>' });
    files.push({ name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="' + NS_PR + '">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="' + NS + '" xmlns:r="' + NS_R + '"><sheets>' +
      sheets.map(function (s, i) { return '<sheet name="' + xesc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="' + NS_PR + '">' +
      sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' });
    files.push({ name: 'xl/styles.xml', data: stylesXml() });
    sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s.sh) }); });
    return zip(files);
  }

  root.Xlsx = { read: read, write: write, colName: colName, colNum: colNum, translateFormula: translateFormula };
})(typeof window !== 'undefined' ? window : globalThis);
