/*
 * Workshop Project Estimate - calculation engine
 *
 * Reproduces the formulas of "Workshop Project Estimate Template":
 *   Assembly sheet  -> computeAssembly()
 *   Summary sheet   -> computeProject().summary
 *   QTY Summary for Job Cost Report -> computeProject().jobCost
 *   Labor Rates and Crews computed columns -> laborRateRow(), crewRow()
 *
 * calcMode "original" reproduces the workbook exactly, including its known
 * errors. calcMode "corrected" (default) fixes them; each fix is marked
 * with FIX: below and listed in FIXES.
 *
 * Works in the browser (window.Engine) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CATS = [
    { key: 'Timb', name: 'Timber Side Materials', short: 'Timber Side' },
    { key: 'Metal', name: 'Metal Side Materials', short: 'Metal Side' },
    { key: 'Hdwr', name: 'Hardware & Accessories Materials', short: 'Hardware & Accessories' },
    { key: 'Othr', name: 'Other', short: 'Other' }
  ];

  var FIXES = [
    { id: 'instTools', title: 'Install Tools & Equipment used the Manufacture rows',
      detail: 'The workbook total for Install Tools & Equipment (CF50) adds the Manufacture tool rows CF17:CF22, and the install "% of Labor" rows multiply Manufacture labor. Corrected: install tools add their own rows and use Install labor.' },
    { id: 'transportCarbon', title: 'Transport carbon never reached the totals',
      detail: 'Assembly cells F29 and F31 look up a blank cell instead of the transport carbon totals (CH13, CH32), so transport carbon is always 0. Corrected: they use the transport carbon totals.' },
    { id: 'mfrTruckCarbon', title: 'Manufacture trucking carbon ignored the number of trips',
      detail: 'MFR Transportation carbon is km x kgCO2e/km for the row, whatever the quantity; Install Transportation multiplies by the quantity. Corrected: both multiply by the quantity.' },
    { id: 'instOtherSub', title: 'Install "Other Subcontractor" rows had no Total Qty formula',
      detail: 'AW33:AW34 are empty in the template, so those rows always cost 0. Corrected: Total Qty = Qty/assembly x Assembly Qty, as on the Manufacture side.' },
    { id: 'gcCategory', title: 'General Conditions items were looked up by description only',
      detail: 'The workbook finds an item by its description and takes the first match, so an item listed twice (for example "Small Tool Purchase" under both MFR and Install Tools and Equipment) always uses the first row\'s price. Corrected: the row from the matching category is used.' },
    { id: 'lodgingAirTime', title: 'Air Time counted twice in the Job Cost Report',
      detail: 'The lodging Air Time row is added to both 01102 (Air Time) and 01104 (Lodging) in Misc Totals. Corrected: 01104 leaves Air Time out.' }
  ];

  // ------------------------------------------------------------- numbers
  // Accepts numbers or simple arithmetic typed like Excel: "=(2.337)/6", "1.6/6"
  function parseExpr(src) {
    var s = String(src).trim();
    if (s.charAt(0) === '=') s = s.slice(1);
    s = s.replace(/,/g, '');
    if (s === '') return null;
    if (!/^[0-9+\-*/().\seE%]+$/.test(s)) return NaN;
    var i = 0;
    function peek() { while (s[i] === ' ') i++; return s[i]; }
    function num() {
      var m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?/.exec(s.slice(i));
      if (!m) throw 0;
      i += m[0].length;
      var v = parseFloat(m[0]);
      return m[0].slice(-1) === '%' ? v / 100 : v;
    }
    function factor() {
      var c = peek();
      if (c === '-') { i++; return -factor(); }
      if (c === '+') { i++; return factor(); }
      if (c === '(') { i++; var v = expr(); if (peek() !== ')') throw 0; i++; return v; }
      return num();
    }
    function term() {
      var v = factor(), c;
      while ((c = peek()) === '*' || c === '/') { i++; var r = factor(); v = c === '*' ? v * r : v / r; }
      return v;
    }
    function expr() {
      var v = term(), c;
      while ((c = peek()) === '+' || c === '-') { i++; var r = term(); v = c === '+' ? v + r : v - r; }
      return v;
    }
    try { var v = expr(); if (peek() !== undefined) return NaN; return isFinite(v) ? v : NaN; }
    catch (e) { return NaN; }
  }

  function val(v) {               // value or null when blank
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var p = parseExpr(v);
    return (p === null || isNaN(p)) ? null : p;
  }
  function num(v) { var x = val(v); return x === null ? 0 : x; }
  function isBadNumber(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'number') return false;
    return isNaN(parseExpr(v));
  }
  function sum(arr, f) { var t = 0; for (var i = 0; i < arr.length; i++) t += f ? f(arr[i]) : arr[i]; return t; }

  // ------------------------------------------------------- standards index
  function laborRateRow(r, settings) {
    var nssfPct = settings && settings.nssfPct != null ? settings.nssfPct : 0.1;
    var gross = num(r.monthlyGross);
    var nssf = gross * nssfPct;
    var total = gross + nssf + num(r.payrollFee);
    var billable = (num(r.workDaysPerMonth) * 12 - num(r.holidayDays) - num(r.ptoDays)) / 12;
    var hourly = billable && num(r.hoursPerDay) ? total / billable / num(r.hoursPerDay) : 0;
    var qPct = settings && settings.qSourceFeePct != null ? settings.qSourceFeePct : 0.09;
    var qVat = settings && settings.qSourceVat != null ? settings.qSourceVat : 1.18;
    var qsource = r.qSourceExempt ? 0 : hourly * qPct * qVat;
    return { nssf: nssf, totalMonthly: total, billableDays: billable, hourly: hourly, qSourceFee: qsource,
             qSourcePct: hourly ? qsource / hourly : 0 };
  }

  function crewRow(c, positions, rateByTitle, settings) {
    var perPerson = settings && settings.crewHoursPerPerson != null ? settings.crewHoursPerPerson : 9;
    var size = 0, cost = 0;
    (positions || []).forEach(function (p) {
      var n = num(c.counts && c.counts[p]);
      size += n;
      cost += n * (rateByTitle[p] ? rateByTitle[p].hourly : 0);
    });
    return { size: size, hoursPerDay: size * perPerson, composite: size ? cost / size : 0 };
  }

  function buildIndex(std) {
    var idx = { material: {}, laborType: {}, crew: {}, rate: {}, gc: {}, gcByCat: {}, settings: std.settings || {} };
    (std.materials || []).forEach(function (m) { if (!(m.material in idx.material)) idx.material[m.material] = m; });
    (std.laborTypes || []).forEach(function (l) { if (!(l.description in idx.laborType)) idx.laborType[l.description] = l; });
    (std.laborRates || []).forEach(function (r) { idx.rate[r.title] = laborRateRow(r, std.settings); });
    (std.crews || []).forEach(function (c) { idx.crew[String(c.crew)] = crewRow(c, std.crewPositions, idx.rate, std.settings); });
    (std.generalConditions || []).forEach(function (g) {
      if (!(g.description in idx.gc)) idx.gc[g.description] = g;
      var k = g.category + '|' + g.description;
      if (!(k in idx.gcByCat)) idx.gcByCat[k] = g;
    });
    return idx;
  }

  function gcUnitCost(g, idx) {
    if (!g) return null;
    if (g.unitCost !== null && g.unitCost !== undefined) return num(g.unitCost);
    var r = idx.rate[g.position];
    return r ? r.hourly : 0;
  }
  // The workbook looks items up by description only (first match in the list).
  function gcFind(idx, desc, cat, fix) {
    if (fix && cat && idx.gcByCat[cat + '|' + desc]) return idx.gcByCat[cat + '|' + desc];   // FIX: gcCategory
    return idx.gc[desc] || null;
  }

  // --------------------------------------------------------------- assembly
  function computeAssembly(a, std, opts) {
    opts = opts || {};
    var idx = opts.index || buildIndex(std);
    var S = idx.settings;
    var fix = opts.calcMode !== 'original';
    var warnings = [];
    var qtyA = num(a.qty);
    var hoursPerMeal = S.hoursPerMeal || 9, hoursPerWeek = S.hoursPerWeek || 54;
    var kmSup = num(a.kmSupplier), kmJob = num(a.kmJobsite);

    function warn(section, msg) { warnings.push({ section: section, msg: msg }); }

    // Materials -----------------------------------------------------------
    function materials(rows, section) {
      return (rows || []).map(function (r, i) {
        var m = r.material ? idx.material[r.material] : null;
        if (r.material && !m) warn(section, 'Row ' + (i + 1) + ': "' + r.material + '" is not in Standard Material Costs');
        if (isBadNumber(r.qty)) warn(section, 'Row ' + (i + 1) + ': quantity "' + r.qty + '" is not a number');
        var qtyPer = num(r.qty);
        var totalQty = val(r.totalQty) !== null ? num(r.totalQty) : qtyPer * qtyA;
        var stdCost = m ? num(m.unitCost) : null;
        var unitCost = val(r.unitCost) !== null ? num(r.unitCost) : (stdCost || 0);
        var steelPer = m ? num(m.steelKg) : 0, co2Per = m ? num(m.co2) : 0;
        var category = r.category || (m ? m.category : '');
        return {
          category: category, itemCode: m ? (m.itemCode || 'NO CODE') : '', unit: m ? m.unit : '',
          qtyPer: qtyPer, totalQty: totalQty, totalQtyOverridden: val(r.totalQty) !== null, stdCost: stdCost, unitCost: unitCost,
          overridden: val(r.unitCost) !== null, totalCost: unitCost * totalQty,
          cutBend: m ? m.cutBend : '', cuts: num(r.cuts), bends: num(r.bends),
          steelPer: steelPer, steel: steelPer * totalQty, co2Per: co2Per, co2: co2Per * totalQty,
          missing: !!(r.material && !m)
        };
      });
    }
    function byCat(rows) {
      var out = {};
      CATS.forEach(function (c) {
        var rs = rows.filter(function (r) { return r.category === c.name; });
        out[c.key] = { cost: sum(rs, function (r) { return r.totalCost; }), co2: sum(rs, function (r) { return r.co2; }),
                       steel: sum(rs, function (r) { return r.steel; }) };
      });
      return out;
    }
    var mfrMat = materials(a.mfrMaterials, 'Manufacture Materials');
    var instMat = materials(a.instMaterials, 'Install Materials');
    mfrMat.forEach(function (r, i) { if (r.category && !CATS.some(function (c) { return c.name === r.category; })) warn('Manufacture Materials', 'Row ' + (i + 1) + ': category "' + r.category + '" is not one of the four summary categories, so it is left out of the totals'); });
    instMat.forEach(function (r, i) { if (r.category && !CATS.some(function (c) { return c.name === r.category; })) warn('Install Materials', 'Row ' + (i + 1) + ': category "' + r.category + '" is not one of the four summary categories, so it is left out of the totals'); });
    var mfrCat = byCat(mfrMat), instCat = byCat(instMat);

    // Labor ---------------------------------------------------------------
    function labor(rows, section) {
      return (rows || []).map(function (r, i) {
        var lt = r.description ? idx.laborType[r.description] : null;
        var crew = (r.crew !== '' && r.crew != null) ? idx.crew[String(r.crew).replace(/\.0+$/, '')] : null;
        var q = num(r.qty), d = num(r.crewDays);
        if (r.description && !lt) warn(section, 'Row ' + (i + 1) + ': "' + r.description + '" is not a labor type');
        if ((r.description || q || d) && !crew) warn(section, 'Row ' + (i + 1) + ': enter a crew number');
        var mhr = crew ? crew.hoursPerDay * q * d : 0;
        var rate = crew ? crew.composite : 0;
        return { item: lt ? lt.item : '', unit: lt ? lt.unit : '', mhr: mhr, rate: rate, total: rate * mhr,
                 crewDays: d * q, noCrew: !crew };
      });
    }
    var mfrLab = labor(a.mfrLabor, 'Manufacture Labor');
    var instLab = labor(a.instLabor, 'Install Labor');
    function laborTotals(rows, payPct, mealCost) {
      var hours = sum(rows, function (r) { return r.mhr; });
      var lab = sum(rows, function (r) { return r.total; });
      var fee = lab * num(payPct);
      var meals = hours / hoursPerMeal;
      return { hours: hours, crewDays: sum(rows, function (r) { return r.crewDays; }), labor: lab, payroll: fee,
               total: lab + fee, meals: meals, mealCost: meals * num(mealCost) };
    }
    var mfrL = laborTotals(mfrLab, a.mfrPayrollPct, a.mfrMealCost);
    var instL = laborTotals(instLab, a.instPayrollPct, a.instMealCost);
    instL.weeks = instL.hours / hoursPerWeek;
    instL.allowance = instL.weeks * num(a.instAllowancePerWeek);

    // Outsource -----------------------------------------------------------
    function outsource(rows, mats, isInst) {
      var cuts = sum(mats, function (r) { return r.cuts; }), bends = sum(mats, function (r) { return r.bends; });
      return (rows || []).map(function (r) {
        var qtyPer = r.kind === 'cuts' ? cuts : r.kind === 'bends' ? bends : num(r.qty);
        var totalQty = qtyPer * qtyA;
        if (isInst && r.kind === 'other' && !fix) totalQty = 0;          // FIX: instOtherSub
        var over = val(r.totalQty) !== null;
        if (over) totalQty = num(r.totalQty);
        return { qtyPer: qtyPer, totalQty: totalQty, totalQtyOverridden: over, total: totalQty * num(r.unitCost) };
      });
    }
    var mfrOut = outsource(a.mfrOutsource, mfrMat, false);
    var instOut = outsource(a.instOutsource, instMat, true);

    // General conditions --------------------------------------------------
    function gc(rows, cat, laborBase, carbonFn) {
      var out = (rows || []).map(function (r) {
        var g = gcFind(idx, r.description, cat, fix);
        var stdCost = gcUnitCost(g, idx);
        var unitCost = val(r.unitCost) !== null ? num(r.unitCost) : (stdCost || 0);
        return { itemCode: g ? g.itemCode : '', unit: g ? g.unit : '', stdCost: stdCost, unitCost: unitCost,
                 overridden: val(r.unitCost) !== null, co2Per: g ? num(g.co2) : 0, qty: num(r.qty), total: 0,
                 isPct: !!(g && /^%/.test(g.unit)), missing: !!(r.description && !g), desc: r.description };
      });
      out.forEach(function (o) {
        if (o.unit === '% of Labor') o.total = o.unitCost * laborBase;
        else if (o.unit !== '% of Tools') o.total = o.qty * o.unitCost;
      });
      var toolBase = sum(out.filter(function (o) { return /small tool/i.test(o.desc || ''); }), function (o) { return o.total; });
      out.forEach(function (o) {
        if (o.unit === '% of Tools') o.total = o.unitCost * toolBase;
        o.co2 = carbonFn ? carbonFn(o) : 0;
      });
      return out;
    }
    var mfrTrans = gc(a.mfrTransport, 'MFR Transport', 0, function (o) {
      var km = o.desc === 'Trucking from Suppliers to Workshop' ? kmSup : o.desc === 'Trucking From Workshop to Jobsite' ? kmJob : null;
      if (km === null) return 0;
      return fix ? o.qty * km * o.co2Per : km * o.co2Per;                // FIX: mfrTruckCarbon
    });
    var mfrTools = gc(a.mfrTools, 'MFR Tools and Equipment', mfrL.total);
    var instTrans = gc(a.instTransport, 'Install Transport', 0, function (o) { return o.qty * o.co2Per * kmJob; });
    var instLodg = gc(a.instLodging, 'Install Lodging', 0);
    var instTools = gc(a.instTools, 'Install Tools and Equipment', fix ? instL.total : mfrL.total);   // FIX: instTools

    var mfrTransTotal = sum(mfrTrans, function (o) { return o.total; });
    var mfrTransCo2 = sum(mfrTrans, function (o) { return o.co2; });
    var mfrToolsTotal = sum(mfrTools, function (o) { return o.total; });
    var instTransTotal = sum(instTrans, function (o) { return o.total; });
    var instTransCo2 = sum(instTrans, function (o) { return o.co2; });
    var lodgTotal = sum(instLodg, function (o) { return o.total; });
    var instToolsOwn = sum(instTools, function (o) { return o.total; });
    var instToolsTotal = fix ? instToolsOwn : mfrToolsTotal;           // FIX: instTools

    // Direct overhead -----------------------------------------------------
    function oh(rows, cat) {
      return (rows || []).map(function (r) {
        var g = gcFind(idx, r.description, cat, fix);
        var stdRate = gcUnitCost(g, idx);
        var rate = val(r.rate) !== null ? num(r.rate) : (stdRate || 0);
        var mhr = num(r.qty) * num(r.mhrPerUnit);
        return { item: g ? g.itemCode : '', unit: g ? g.unit : '', stdRate: stdRate, rate: rate,
                 overridden: val(r.rate) !== null, mhr: mhr, total: mhr * rate, missing: !!(r.description && !g) };
      });
    }
    var ohLab = oh(a.ohLabor, 'Direct OH Labor');
    var ohSpon = oh(a.ohSponsor, 'Direct OH Sponsorship');
    var equip = (a.equipSponsor || []).map(function (r) {
      var g = gcFind(idx, r.description, 'Direct OH Plant & Equipment Sponsorship', fix);
      var stdCost = gcUnitCost(g, idx);
      var unitCost = val(r.unitCost) !== null ? num(r.unitCost) : (stdCost || 0);
      return { item: g ? g.itemCode : '', unit: g ? g.unit : '', stdCost: stdCost, unitCost: unitCost,
               overridden: val(r.unitCost) !== null, total: num(r.qty) * unitCost, missing: !!(r.description && !g) };
    });
    var ohLabTotal = sum(ohLab, function (o) { return o.total; });
    var ohSponTotal = sum(ohSpon, function (o) { return o.total; });
    var equipTotal = sum(equip, function (o) { return o.total; });

    // Assembly summary (cells E11:G42) -------------------------------------
    var E = {};
    E.mfrCat = mfrCat; E.instCat = instCat;
    E.mfrMeals = mfrL.mealCost; E.instMeals = instL.mealCost;
    E.mfrMat = sum(CATS, function (c) { return mfrCat[c.key].cost; }) + E.mfrMeals;
    E.mfrMatCo2 = sum(CATS, function (c) { return mfrCat[c.key].co2; });
    E.mfrMatSteel = sum(CATS, function (c) { return mfrCat[c.key].steel; });
    E.instMat = sum(CATS, function (c) { return instCat[c.key].cost; }) + E.instMeals;
    E.instMatCo2 = sum(CATS, function (c) { return instCat[c.key].co2; });
    E.instMatSteel = sum(CATS, function (c) { return instCat[c.key].steel; });
    E.totalMat = E.mfrMat + E.instMat;
    E.totalMatCo2 = E.mfrMatCo2 + E.instMatCo2;
    E.totalSteel = E.mfrMatSteel + E.instMatSteel;
    E.mfrLabor = mfrL.total;
    E.instLabor = instL.total;
    E.mfrOutsource = sum(mfrOut, function (o) { return o.total; });
    E.instOutsource = sum(instOut, function (o) { return o.total; });
    E.mfrTransport = mfrTransTotal;
    E.mfrTransportCo2 = fix ? mfrTransCo2 : 0;                          // FIX: transportCarbon
    E.mfrTools = mfrToolsTotal;
    E.instTransport = instTransTotal;
    E.instTransportCo2 = fix ? instTransCo2 : 0;                        // FIX: transportCarbon
    E.instLodging = lodgTotal;
    E.instTools = instToolsTotal;
    E.ohLabor = ohLabTotal;
    E.totalNotSponsored = E.mfrTransport + E.mfrTools + E.instTransport + E.instLodging + E.instTools + E.ohLabor;
    E.ohSponsor = ohSponTotal;
    E.equipSponsor = equipTotal;

    // Indirect OH (CA94:CD109) ----------------------------------------------
    var directCost = E.totalMat + E.mfrLabor + E.instLabor + E.mfrOutsource + E.instOutsource +
      E.mfrTransport + E.mfrTools + E.instTransport + E.instLodging + E.instTools + E.ohLabor + E.ohSponsor + E.equipSponsor;
    var indirect = (a.indirectOH || []).map(function (r) { return { total: num(r.pct) * directCost }; });
    var indirectRows = sum(indirect, function (o) { return o.total; });
    var emiOffice = num(a.emiOfficePct) * directCost;
    E.indirect = indirectRows + emiOffice;
    E.totalSponsored = E.ohSponsor + E.equipSponsor + E.indirect;
    E.total = E.mfrTransport + E.mfrTools + E.instTransport + E.instLodging + E.instTools + E.ohLabor +
      E.ohSponsor + E.equipSponsor + E.indirect + E.mfrLabor + E.instLabor + E.mfrOutsource + E.instOutsource +
      E.instMat + E.mfrMat;
    E.marketCost = E.totalSteel * num(opts.steelRate != null ? opts.steelRate : 12000);
    E.totalCo2 = E.instTransportCo2 + E.mfrTransportCo2 + E.totalMatCo2;

    // Misc totals (CA114:CC129) - job cost codes ----------------------------
    var gcAll = [].concat(mfrTrans, mfrTools, instTrans, instLodg, instTools);
    function byCode(code) { return sum(gcAll.filter(function (o) { return String(o.itemCode).slice(0, 5) === code; }), function (o) { return o.total; }); }
    function indirectByCode(code) {
      var t = 0;
      (a.indirectOH || []).forEach(function (r, i) { if (r.code === code) t += indirect[i].total; });
      return t;
    }
    var airTimeLodging = sum(instLodg.filter(function (o) { return o.desc === 'Air Time'; }), function (o) { return o.total; });
    var misc = {
      Office_Supplies: indirectByCode('SP-GL01902'),
      Air_Time: indirectByCode('SP-GL01903') + airTimeLodging,
      Mobile_Money: byCode('01103'),
      Lodging: fix ? lodgTotal - airTimeLodging : lodgTotal,            // FIX: lodgingAirTime
      Transport_Personnel: byCode('01105'),
      Trucking: byCode('01106'),
      OutofTown_Allowance: instL.allowance,
      Small_Tools: byCode('01115'),
      Tool_Repair: byCode('01116'),
      PPE: byCode('01117'),
      Fuel1: byCode('01500'),
      Fuel2: byCode('01505'),
      Crane_Rental: byCode('01510'),
      Equipment_Rental: byCode('01520'),
      Equipment_Usage_Fee: byCode('01530')
    };

    // Fields of the Assembly Data Table (names used by Summary + job cost) --
    var F = {
      MFR_Mat_Total: E.mfrMat, MFR_Mat_CarbTotal: E.mfrMatCo2, MFR_Mat_SteelTotal: E.mfrMatSteel,
      INST_Mat_Total: E.instMat, INST_Mat_CarbTotal: E.instMatCo2, INST_Mat_SteelTotal: E.instMatSteel,
      MFR_Labor: E.mfrLabor, INST_Labor: E.instLabor, MFR_Outsource: E.mfrOutsource, INST_Outsource: E.instOutsource,
      MFR_Transport: E.mfrTransport, MFR_Transport_Carb: E.mfrTransportCo2, MFR_Tools: E.mfrTools,
      INST_Tranport: E.instTransport, INST_Tranport_Carb: E.instTransportCo2, INST_Lodging: E.instLodging,
      INST_Tools: E.instTools, OH_Labor_Paid: E.ohLabor, OH_Labor_Sponsor: E.ohSponsor, OH_Plant_Sponsor: E.equipSponsor,
      Indirect_OH_Sponsor: E.indirect, TOTAL_COST: E.total, MFR_Meals: E.mfrMeals, INST_Meals: E.instMeals,
      Total_Carbon: E.totalCo2, Standard_Market_Cost: E.marketCost
    };
    CATS.forEach(function (c) {
      F['MFR_Mat_' + c.key + '_Total'] = mfrCat[c.key].cost; F['MFR_Mat_' + c.key + '_CarbTotal'] = mfrCat[c.key].co2;
      F['MFR_Mat_' + c.key + '_SteelTotal'] = mfrCat[c.key].steel;
      F['INST_Mat_' + c.key + '_Total'] = instCat[c.key].cost; F['INST_Mat_' + c.key + '_CarbTotal'] = instCat[c.key].co2;
      F['INST_Mat_' + c.key + '_SteelTotal'] = instCat[c.key].steel;
    });
    Object.keys(misc).forEach(function (k) { F[k] = misc[k]; });

    return {
      rows: { mfrMaterials: mfrMat, instMaterials: instMat, mfrLabor: mfrLab, instLabor: instLab,
              mfrOutsource: mfrOut, instOutsource: instOut, mfrTransport: mfrTrans, mfrTools: mfrTools,
              instTransport: instTrans, instLodging: instLodg, instTools: instTools, ohLabor: ohLab,
              ohSponsor: ohSpon, equipSponsor: equip, indirectOH: indirect },
      mfrLaborTotals: mfrL, instLaborTotals: instL,
      sections: { mfrTransport: mfrTransTotal, mfrTransportCo2: mfrTransCo2, mfrTools: mfrToolsTotal,
                  instTransport: instTransTotal, instTransportCo2: instTransCo2, instLodging: lodgTotal,
                  instTools: instToolsTotal, instToolsOwnRows: instToolsOwn, ohLabor: ohLabTotal, ohSponsor: ohSponTotal,
                  equipSponsor: equipTotal, directCost: directCost, indirectRows: indirectRows, emiOffice: emiOffice,
                  indirectPct: sum(a.indirectOH || [], function (r) { return num(r.pct); }) },
      E: E, misc: misc, fields: F, warnings: warnings
    };
  }

  // ---------------------------------------------------------------- project
  function computeProject(p, opts) {
    opts = opts || {};
    var std = p.standards;
    var idx = buildIndex(std);
    var mode = opts.calcMode || p.calcMode || 'corrected';
    var results = (p.assemblies || []).map(function (a) {
      return computeAssembly(a, std, { index: idx, calcMode: mode, steelRate: p.steelRate });
    });
    function tot(field) { return sum(results, function (r) { return r.fields[field] || 0; }); }
    var s = {};
    var fieldNames = results.length ? Object.keys(results[0].fields) : [];
    fieldNames.forEach(function (f) { s[f] = tot(f); });
    var summary = {
      fields: s,
      totalMaterials: tot('MFR_Mat_Total') + tot('INST_Mat_Total'),
      totalMaterialsCo2: tot('MFR_Mat_CarbTotal') + tot('INST_Mat_CarbTotal'),
      totalSteel: tot('MFR_Mat_SteelTotal') + tot('INST_Mat_SteelTotal'),
      total: tot('MFR_Transport') + tot('MFR_Tools') + tot('INST_Tranport') + tot('INST_Lodging') + tot('INST_Tools') +
             tot('OH_Labor_Paid') + tot('OH_Labor_Sponsor') + tot('OH_Plant_Sponsor') + tot('Indirect_OH_Sponsor') +
             tot('MFR_Labor') + tot('INST_Labor') + tot('MFR_Outsource') + tot('INST_Outsource') +
             tot('INST_Mat_Total') + tot('MFR_Mat_Total')
    };
    summary.marketRate = summary.totalSteel * num(p.steelRate != null ? p.steelRate : 12000);
    summary.totalCo2 = tot('INST_Tranport_Carb') + tot('MFR_Transport_Carb') + summary.totalMaterialsCo2;
    var jobCost = computeJobCost(p, results, idx);
    return { assemblies: results, summary: summary, jobCost: jobCost, index: idx, calcMode: mode };
  }

  // ------------------------------------------------- QTY Summary for Job Cost
  function computeJobCost(p, results, idx) {
    var std = p.standards;
    var layout = std.jobCostLayout || [];
    var asms = p.assemblies || [];
    // master tables
    var laborMaster = [], ohMaster = [], matMaster = [];
    asms.forEach(function (a, ai) {
      var r = results[ai];
      (a.mfrLabor || []).forEach(function (row, i) { laborMaster.push({ assembly: a.name, type: 'MFR', item: r.rows.mfrLabor[i].item, total: r.rows.mfrLabor[i].total }); });
      (a.instLabor || []).forEach(function (row, i) { laborMaster.push({ assembly: a.name, type: 'INST', item: r.rows.instLabor[i].item, total: r.rows.instLabor[i].total }); });
      (a.ohLabor || []).forEach(function (row, i) { ohMaster.push({ item: r.rows.ohLabor[i].item, total: r.rows.ohLabor[i].total }); });
      (a.ohSponsor || []).forEach(function (row, i) { ohMaster.push({ item: r.rows.ohSponsor[i].item, total: r.rows.ohSponsor[i].total }); });
      (a.mfrMaterials || []).forEach(function (row, i) { matMaster.push({ material: row.material, totalQty: r.rows.mfrMaterials[i].totalQty, unitCost: r.rows.mfrMaterials[i].unitCost, unit: r.rows.mfrMaterials[i].unit }); });
      (a.instMaterials || []).forEach(function (row, i) { matMaster.push({ material: row.material, totalQty: r.rows.instMaterials[i].totalQty, unitCost: r.rows.instMaterials[i].unitCost, unit: r.rows.instMaterials[i].unit }); });
    });
    function fieldSum(f) { return sum(results, function (r) { return r.fields[f] || 0; }); }

    var byRow = {}, lines = [], usedLaborCodes = {}, usedOhCodes = {};
    layout.forEach(function (L) {
      var out = { row: L.row, label: L.label, type: L.type, budget: null };
      if (L.type === 'fields') out.budget = sum(L.fields, fieldSum);
      else if (L.type === 'ohItem') {
        usedOhCodes[L.code] = 1;
        var isReg = L.label.charAt(7) === 'R';
        var v = sum(ohMaster.filter(function (m) { return m.item === L.code; }), function (m) { return m.total; });
        out.budget = L.regOnly ? (isReg && v !== 0 ? v : '-') : v;
      } else if (L.type === 'labor') {
        var reg = L.label.charAt(7) === 'R';
        if (reg) usedLaborCodes[L.laborType + '|' + L.code] = 1;
        var t = sum(laborMaster.filter(function (m) { return m.item === L.code && m.type === L.laborType; }), function (m) { return m.total; });
        out.budget = (!L.regOnly || reg) ? (t === 0 ? '-' : t) : '-';
      } else if (L.type === 'payroll') {
        out.budget = fieldSum('MFR_Labor') + fieldSum('INST_Labor') - sum(laborMaster, function (m) { return m.total; });
      }
      byRow[L.row] = out;
      lines.push(out);
    });
    // materials list: every standard material (sorted, unique) + any typed ones not in the list
    var names = {}, matList = [];
    (std.materials || []).forEach(function (m) { names[m.material] = 1; });
    matMaster.forEach(function (m) { if (m.material && !names[m.material]) { names[m.material] = 2; } });
    var sorted = Object.keys(names).sort(function (x, y) { return x < y ? -1 : x > y ? 1 : 0; });
    var matTotal = 0;
    sorted.forEach(function (name) {
      var rows = matMaster.filter(function (m) { return m.material === name; });
      var q = sum(rows, function (m) { return m.totalQty; });
      var price = rows.length ? rows[0].unitCost : '-';
      var budget = q === 0 ? '-' : q * (typeof price === 'number' ? price : 0);
      if (typeof budget === 'number') matTotal += budget;
      matList.push({ label: name, type: 'material', qty: q, unitPrice: price, budget: budget, notInStandard: names[name] === 2,
                     unit: (idx.material[name] || {}).unit || (rows[0] && rows[0].unit) || '' });
    });
    // sums (computed after so they can refer to any row; later sums can include earlier sums)
    lines.forEach(function (out, i) {
      var L = layout[i];
      if (L.type === 'sum') {
        out.budget = sum(L.rows, function (r) { var b = byRow[r] && byRow[r].budget; return typeof b === 'number' ? b : 0; });
      }
    });
    lines.forEach(function (out, i) {   // second pass for sums of sums (e.g. Total Labor)
      var L = layout[i];
      if (L.type === 'sum') out.budget = sum(L.rows, function (r) { var b = byRow[r] && byRow[r].budget; return typeof b === 'number' ? b : 0; });
    });
    lines.forEach(function (out) {
      if (out.type === 'materialsTotal') out.budget = matTotal + fieldSum('INST_Meals') + fieldSum('MFR_Meals');
    });
    // labor that has no line in the report (it would be silently left out of the workbook's report)
    var unlisted = {};
    laborMaster.forEach(function (m) {
      if (!m.total) return;
      if (!usedLaborCodes[m.type + '|' + m.item]) unlisted[m.type + ' ' + (m.item || '(no item)')] = (unlisted[m.type + ' ' + (m.item || '(no item)')] || 0) + m.total;
    });
    ohMaster.forEach(function (m) {
      if (!m.total || /^SP/.test(m.item)) return;
      if (!usedOhCodes[m.item]) unlisted['OH ' + (m.item || '(no item)')] = (unlisted['OH ' + (m.item || '(no item)')] || 0) + m.total;
    });
    return { lines: lines, materials: matList, unlisted: unlisted, laborMaster: laborMaster, materialsMaster: matMaster };
  }

  // ------------------------------------------------------------- new assembly
  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  function newAssembly(std, name) {
    var t = JSON.parse(JSON.stringify(std.assemblyTemplate || {}));
    t.id = uid();
    t.name = name || 'Assembly 1';
    ['mfrMaterials', 'instMaterials', 'mfrLabor', 'instLabor', 'mfrOutsource', 'instOutsource', 'mfrTransport', 'mfrTools',
     'instTransport', 'instLodging', 'instTools', 'ohLabor', 'ohSponsor', 'equipSponsor', 'indirectOH'].forEach(function (k) {
      t[k] = (t[k] || []).map(function (r) { r = Object.assign({}, r); r.id = uid(); return r; });
    });
    if (t.qty == null) t.qty = 1;
    return t;
  }

  return {
    CATS: CATS, FIXES: FIXES, parseExpr: parseExpr, val: val, num: num, isBadNumber: isBadNumber,
    laborRateRow: laborRateRow, crewRow: crewRow, buildIndex: buildIndex, gcUnitCost: gcUnitCost,
    computeAssembly: computeAssembly, computeProject: computeProject, newAssembly: newAssembly, uid: uid
  };
});
