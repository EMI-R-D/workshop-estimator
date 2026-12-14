/* Reads a Workshop Project Estimate workbook (.xlsm / .xlsx) into the app's JSON.
 * JavaScript port of importer.py (kept in step with it; tools/compare-import checks both give the same result).
 * Only the INPUTS are read; everything the workbook calculates is recalculated by engine.js. */
(function (root) {
  'use strict';
  var X = root.Xlsx;
  var ARITH = /^[0-9+\-*/().\s eE]+$/;
  var TEMPLATE_SHEET = 'Assembly TEMPLATE';
  var QTY_SHEET = 'QTY Summary for Job Cost Report';

  function newId() {
    var b = new Uint8Array(6); crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function isFormula(v) { return typeof v === 'string' && v.charAt(0) === '='; }
  function blank(v) { return v === null || v === undefined || (typeof v === 'string' && v.trim() === ''); }
  function numOrNone(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function text(v) { return v === null || v === undefined ? '' : String(v); }
  function col(first, k) { return X.colName(X.colNum(first) + k); }
  function range(a, b) { var o = []; for (var i = a; i < b; i++) o.push(i); return o; }

  function qtyInput(s, addr) {
    var raw = s.raw(addr);
    if (isFormula(raw)) {
      var body = raw.slice(1);
      if (ARITH.test(body)) return '=' + body;
      return numOrNone(s.val(addr));
    }
    if (typeof raw === 'number') return raw;
    if (typeof raw === 'string') {
      var t = raw.trim();
      if (!t) return null;
      var n = Number(t);
      return isNaN(n) ? null : n;
    }
    return null;
  }
  function override(s, addr, standard) {
    var raw = s.raw(addr);
    if (isFormula(raw) || blank(raw)) return null;
    var n = numOrNone(raw);
    if (n === null) return null;
    if (typeof standard === 'number' && Math.abs(n - standard) < 1e-9) return null;
    return n;
  }
  function table(s, prefix) {
    var best = null;
    for (var i = 0; i < s.tables.length; i++) {
      if (String(s.tables[i].name).replace(/\d+$/, '') === prefix) { best = s.tables[i]; break; }
    }
    if (!best) return { first: null, rows: [] };
    var m = /([A-Z]+)(\d+):([A-Z]+)(\d+)/.exec(best.ref);
    return { first: m[1], rows: range(+m[2] + 1, +m[4] + 1) };
  }

  // ---------------------------------------------------------------- standards
  function readStandards(wb) {
    var std = {}, s = wb.sheets['Labor Rates and Crews'];
    if (!s) throw new Error('This workbook has no "Labor Rates and Crews" sheet. Is it a Workshop estimate workbook?');
    var rates = [];
    table(s, 'LaborRates').rows.forEach(function (r) {
      var title = s.val('B' + r);
      if (blank(title)) return;
      rates.push({
        id: s.val('A' + r), title: String(title),
        monthlyGross: numOrNone(s.val('C' + r)) || 0, payrollFee: numOrNone(s.val('E' + r)) || 0,
        workDaysPerMonth: numOrNone(s.val('G' + r)) || 0, hoursPerDay: numOrNone(s.val('H' + r)) || 0,
        holidayDays: numOrNone(s.val('I' + r)) || 0, ptoDays: numOrNone(s.val('J' + r)) || 0
      });
    });
    std.laborRates = rates;
    std.classCodes = table(s, 'ClassCodes').rows.filter(function (r) { return !blank(s.val('A' + r)); })
      .map(function (r) { return { code: text(s.val('A' + r)), description: text(s.val('B' + r)) }; });

    var cr = table(s, 'Crews'), hdr = cr.rows.length ? cr.rows[0] - 1 : 22, letters = 'BCDEFG'.split('');
    var positions = letters.map(function (c) { return String(s.val(c + hdr)); });
    std.crewPositions = positions;
    std.crews = cr.rows.filter(function (r) { return !blank(s.val('A' + r)); }).map(function (r) {
      var counts = {};
      letters.forEach(function (c, i) { counts[positions[i]] = numOrNone(s.val(c + r)) || 0; });
      return { crew: s.val('A' + r), counts: counts };
    });
    std.laborTypes = table(s, 'LaborType').rows.filter(function (r) { return !blank(s.val('M' + r)); }).map(function (r) {
      return { item: text(s.val('L' + r)), description: text(s.val('M' + r)), unit: text(s.val('N' + r)), standardCrew: numOrNone(s.val('O' + r)) };
    });

    s = wb.sheets['Standard Material Costs'];
    std.materials = table(s, 'StandardCost').rows.filter(function (r) { return !blank(s.val('D' + r)); }).map(function (r) {
      return {
        category: text(s.val('A' + r)), subcategory: text(s.val('B' + r)), itemCode: text(s.val('C' + r)).trim(),
        material: text(s.val('D' + r)), unit: text(s.val('E' + r)), cutBend: text(s.val('F' + r)),
        unitCost: numOrNone(s.val('G' + r)) || 0, steelKg: numOrNone(s.val('H' + r)) || 0, co2: numOrNone(s.val('I' + r)) || 0,
        altValue: numOrNone(s.val('J' + r)), notes: text(s.val('K' + r))
      };
    });

    s = wb.sheets['General Conditions Standard'];
    var titles = {}; rates.forEach(function (r) { titles[r.title] = 1; });
    std.generalConditions = table(s, 'GeneralCStandard').rows.filter(function (r) { return !blank(s.val('C' + r)); }).map(function (r) {
      var pos = text(s.val('F' + r)), usesRate = isFormula(s.raw('G' + r)) && titles[pos];
      return {
        category: text(s.val('A' + r)), itemCode: text(s.val('B' + r)), description: text(s.val('C' + r)),
        classCode: text(s.val('D' + r)), unit: text(s.val('E' + r)), position: pos,
        unitCost: usesRate ? null : (numOrNone(s.val('G' + r)) || 0),
        co2: numOrNone(s.val('H' + r)) || 0, co2Unit: text(s.val('I' + r))
      };
    });
    std.settings = { nssfPct: 0.10, crewHoursPerPerson: 9, hoursPerMeal: 9, hoursPerWeek: 54, qSourceFeePct: 0.09, qSourceVat: 1.18 };
    if (wb.sheets[TEMPLATE_SHEET]) std.assemblyTemplate = readAssembly(wb.sheets[TEMPLATE_SHEET], std, true);
    if (wb.sheets[QTY_SHEET]) std.jobCostLayout = readJobCostLayout(wb.sheets[QTY_SHEET]);
    return std;
  }

  // ----------------------------------------------------------------- assembly
  function gcLookup(std, desc) { return std.generalConditions.filter(function (g) { return g.description === desc; })[0] || null; }
  function gcStdCost(g) { return g && g.unitCost !== null ? g.unitCost : null; }
  function matLookup(std, name) { return std.materials.filter(function (m) { return m.material === name; })[0] || null; }

  function readAssembly(s, std, template) {
    var q9 = qtyInput(s, 'E9');
    var a = {
      id: newId(), name: template ? 'Assembly 1' : s.title,
      tag: text(s.val('E7')), description: text(s.val('E8')),
      qty: q9 !== null ? q9 : 1, kmSupplier: qtyInput(s, 'CC5'), kmJobsite: qtyInput(s, 'CC6')
    };
    function materials(prefix) {
      var t = table(s, prefix), out = [];
      if (!t.first) return out;
      t.rows.forEach(function (r) {
        var C = function (k) { return col(t.first, k) + r; };
        var mat = s.val(C(2)), qty = qtyInput(s, C(4));
        if (blank(mat) && qty === null) return;
        var m = matLookup(std, text(mat));
        out.push({
          id: newId(), category: text(s.val(C(0))), subcategory: text(s.val(C(1))), material: text(mat), qty: qty,
          unitCost: override(s, C(8), m ? m.unitCost : null), totalQty: override(s, C(6), null),
          cuts: qtyInput(s, C(11)), bends: qtyInput(s, C(12)), notes: text(s.val(C(17)))
        });
      });
      return out;
    }
    a.mfrMaterials = materials('MFR_Materials');
    a.instMaterials = materials('INST_Materials');

    function labor(prefix) {
      var t = table(s, prefix), out = [];
      if (!t.first) return out;
      t.rows.forEach(function (r) {
        var C = function (k) { return col(t.first, k) + r; };
        var desc = s.val(C(0)), crew = s.val(C(4)), q = qtyInput(s, C(2)), d = qtyInput(s, C(5));
        if (blank(desc) && blank(crew) && q === null && d === null) return;
        out.push({ id: newId(), description: text(desc), qty: q, crew: text(crew), crewDays: d });
      });
      return out;
    }
    a.mfrLabor = labor('MFR_Labor');
    a.instLabor = labor('InstallLabor');
    a.mfrPayrollPct = numOrNone(s.val('AI9')) || 0;
    a.mfrMealCost = numOrNone(s.val('AI10')) || 0;
    a.instPayrollPct = numOrNone(s.val('BQ9')) || 0;
    a.instAllowancePerWeek = numOrNone(s.val('BQ10')) || 0;
    a.instMealCost = numOrNone(s.val('BQ11')) || 0;

    function outsource(prefix) {
      var t = table(s, prefix), out = [];
      if (!t.first) return out;
      t.rows.forEach(function (r) {
        var C = function (k) { return col(t.first, k) + r; };
        var rawQ = s.raw(C(2)), kind = 'other';
        if (isFormula(rawQ) && rawQ.indexOf('Cuts/Assembly') >= 0) kind = 'cuts';
        else if (isFormula(rawQ) && rawQ.indexOf('Bends/Assembly') >= 0) kind = 'bends';
        out.push({
          id: newId(), kind: kind, category: text(s.val(C(0))), subcategory: text(s.val(C(1))),
          qty: kind !== 'other' ? null : qtyInput(s, C(2)), totalQty: override(s, C(4), null),
          unit: text(s.val(C(3))), unitCost: numOrNone(s.val(C(5))) || 0
        });
      });
      return out;
    }
    a.mfrOutsource = outsource('MFROutsource');
    a.instOutsource = outsource('INST_Outsource');

    function gcRows(rows) {
      var out = [];
      rows.forEach(function (r) {
        var desc = s.val('CB' + r);
        if (blank(desc)) return;
        var g = gcLookup(std, text(desc)), q = s.raw('CC' + r);
        out.push({
          id: newId(), description: text(desc),
          qty: (typeof q === 'string' && q.trim() === '-') ? null : qtyInput(s, 'CC' + r),
          unitCost: override(s, 'CE' + r, gcStdCost(g))
        });
      });
      return out;
    }
    a.mfrTransport = gcRows(table(s, 'MFR_Transport').rows);
    a.mfrTools = gcRows(range(17, 23));
    a.instTransport = gcRows(table(s, 'InstallTransport').rows);
    a.instLodging = gcRows(table(s, 'InstallLodging').rows);
    a.instTools = gcRows(range(44, 50));

    function ohRows(prefix) {
      var out = [];
      table(s, prefix).rows.forEach(function (r) {
        var desc = s.val('CB' + r);
        if (blank(desc)) return;
        var g = gcLookup(std, text(desc));
        out.push({ id: newId(), description: text(desc), qty: qtyInput(s, 'CC' + r), mhrPerUnit: qtyInput(s, 'CE' + r), rate: override(s, 'CG' + r, gcStdCost(g)) });
      });
      return out;
    }
    a.ohLabor = ohRows('DirectOH_Labor');
    a.ohSponsor = ohRows('DirectOH_LaborSponsorship');
    a.equipSponsor = [];
    table(s, 'DirectOH_EquipmentSponsorship').rows.forEach(function (r) {
      var desc = s.val('CB' + r);
      if (blank(desc)) return;
      var g = gcLookup(std, text(desc));
      a.equipSponsor.push({ id: newId(), description: text(desc), qty: qtyInput(s, 'CC' + r), unitCost: override(s, 'CE' + r, gcStdCost(g)) });
    });
    a.indirectOH = [];
    table(s, 'IndirectOH_Sponsor').rows.forEach(function (r) {
      if (blank(s.val('CB' + r))) return;
      a.indirectOH.push({ id: newId(), code: text(s.val('CA' + r)), description: text(s.val('CB' + r)), pct: numOrNone(s.val('CC' + r)) || 0 });
    });
    a.emiOfficePct = numOrNone(s.val('CC107')) || 0;
    return a;
  }

  // --------------------------------------------------------- job cost layout
  function readJobCostLayout(s) {
    var lines = [];
    for (var r = 5; r < 141; r++) {
      var f = s.raw('D' + r); f = typeof f === 'string' ? f : '';
      var lab = text(s.val('A' + r)), line = { row: r, label: lab }, m;
      if (r === 5) line.type = 'header';
      else if (f.indexOf('ANCHORARRAY(D141)') >= 0) line.type = 'materialsTotal';
      else if (/AssemblyData\[(\w+)\]/.test(f) && f.indexOf('LaborMaster') < 0 && f.indexOf('-SUM(') < 0) {
        line.type = 'fields'; line.fields = [];
        var re = /AssemblyData\[(\w+)\]/g; while ((m = re.exec(f))) line.fields.push(m[1]);
      } else if (f.indexOf('Summary!E22:E23') >= 0) { line.type = 'fields'; line.fields = ['MFR_Outsource', 'INST_Outsource']; }
      else if (f.indexOf('-SUM(LaborMaster') >= 0) line.type = 'payroll';
      else if (f.indexOf('DirectOHLaborMaster') >= 0) { line.type = 'ohItem'; line.code = lab.slice(0, 6); line.regOnly = f.indexOf('MID(') >= 0; }
      else if (f.indexOf('LaborMaster') >= 0) {
        line.laborType = f.indexOf('"INST"') >= 0 ? 'INST' : 'MFR';
        line.type = 'labor';
        if (f.indexOf('MID(A' + r + ',3,4)-1') >= 0) line.code = 'PL' + ('0000' + (parseInt(lab.slice(2, 6), 10) - 1)).slice(-4);
        else line.code = lab.slice(0, 6);
        line.regOnly = f.indexOf('MID(A' + r + ',8,1)="R"') >= 0;
      } else if (f.indexOf('=SUM(D') === 0 || /^=D\d+(\+D\d+)+$/.test(f)) {
        line.type = 'sum';
        var rows = [], rr = /D(\d+):D(\d+)/g;
        while ((m = rr.exec(f))) for (var k = +m[1]; k <= +m[2]; k++) rows.push(k);
        var rest = f.replace(/D\d+:D\d+/g, ''), r1 = /D(\d+)/g;
        while ((m = r1.exec(rest))) rows.push(+m[1]);
        line.rows = rows;
      } else if (lab) line.type = 'section';
      else line.type = 'blank';
      if (line.type === 'blank' && lines.length && lines[lines.length - 1].type === 'blank') continue;
      lines.push(line);
    }
    lines.push({ row: 141, label: '', type: 'materials' });
    return lines;
  }

  function isAssemblySheet(s) { return s.raw('CA114') === 'Misc Totals'; }

  // ArrayBuffer -> Promise<project>
  function readWorkbook(buf) {
    return X.read(buf).then(function (wb) {
      var std = readStandards(wb), sum = wb.sheets.Summary;
      var project = {
        id: newId(),
        name: sum ? text(sum.val('E4')) : '', number: sum ? text(sum.val('E5')) : '',
        steelRate: (sum ? numOrNone(sum.val('J8')) : null) || 12000,
        calcMode: 'corrected', assemblies: [], standards: std
      };
      wb.sheetnames.forEach(function (title) {
        var s = wb.sheets[title];
        if (title === TEMPLATE_SHEET || !isAssemblySheet(s)) return;
        project.assemblies.push(readAssembly(s, std, false));
      });
      return project;
    });
  }

  root.Importer = { readWorkbook: readWorkbook, newId: newId };
})(typeof window !== 'undefined' ? window : globalThis);
