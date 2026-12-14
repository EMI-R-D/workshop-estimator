// Compares the engine with the values Excel saved in a project workbook.
//   python tools/importer.py "<workbook>.xlsm" out.json --expected
//   node tools/verify.js out.json [original|corrected]
const fs = require('fs');
const path = require('path');
const Engine = require(path.join(__dirname, '..', 'web', 'js', 'engine.js'));

const file = process.argv[2];
const mode = process.argv[3] || 'original';
const p = JSON.parse(fs.readFileSync(file, 'utf8'));
const res = Engine.computeProject(p, { calcMode: mode });

let checked = 0, bad = 0, skipped = 0;
function close(a, b) {
  if (typeof b !== 'number') return null;
  return Math.abs(a - b) <= Math.max(0.005, Math.abs(b) * 1e-9);
}
p.assemblies.forEach((a, i) => {
  const f = res.assemblies[i].fields;
  for (const [k, exp] of Object.entries(a._expected || {})) {
    const got = f[k];
    if (typeof exp !== 'number') {
      // Excel shows an error (#VALUE!, "-" ...) - note it, can't compare
      if (exp !== null && exp !== 0) { skipped++; console.log(`  skip ${a.name}.${k}: Excel shows ${JSON.stringify(exp)}, engine ${got}`); }
      continue;
    }
    checked++;
    if (!close(got, exp)) { bad++; console.log(`  DIFF ${a.name}.${k}: excel=${exp} engine=${got}`); }
  }
});

const S = res.summary, ES = p._expectedSummary || {};
const sumMap = { E7: S.totalMaterials, E8: S.fields.MFR_Mat_Total, E14: S.fields.INST_Mat_Total, E20: S.fields.MFR_Labor,
  E21: S.fields.INST_Labor, E33: S.fields.Indirect_OH_Sponsor, E34: S.total, E36: S.marketRate, E38: S.totalCo2 };
for (const [c, got] of Object.entries(sumMap)) {
  const exp = ES[c];
  if (typeof exp !== 'number') { skipped++; console.log(`  skip Summary!${c}: Excel shows ${JSON.stringify(exp)}, engine ${got}`); continue; }
  checked++;
  if (!close(got, exp)) { bad++; console.log(`  DIFF Summary!${c}: excel=${exp} engine=${got}`); }
}

const EJ = p._expectedJobCost || {};
res.jobCost.lines.forEach(l => {
  if (!(String(l.row) in EJ) || l.type === 'section' || l.type === 'blank' || l.type === 'header') return;
  const exp = EJ[String(l.row)];
  const got = l.budget;
  if (typeof exp !== 'number') {
    if (exp === '-' && (got === '-' )) { checked++; return; }
    if (exp === null && (got === null || got === 0 || got === '-')) return;
    skipped++; console.log(`  skip QTY!D${l.row} ${l.label}: Excel ${JSON.stringify(exp)}, engine ${JSON.stringify(got)}`); return;
  }
  checked++;
  if (!close(typeof got === 'number' ? got : 0, exp)) { bad++; console.log(`  DIFF QTY!D${l.row} ${l.label}: excel=${exp} engine=${got}`); }
});
const EM = p._expectedMaterials || {};
res.jobCost.materials.forEach(m => {
  const e = EM[m.label];
  if (!e) return;
  checked++;
  const okQ = close(m.qty, e[0]);
  const okB = typeof e[2] === 'number' ? close(typeof m.budget === 'number' ? m.budget : 0, e[2]) : (m.budget === '-');
  if (!okQ || !okB) { bad++; console.log(`  DIFF material ${m.label}: excel=${JSON.stringify(e)} engine=[${m.qty}, ${m.unitPrice}, ${m.budget}]`); }
});

console.log(`${path.basename(file)} [${mode}]: ${checked} values compared, ${bad} differ, ${skipped} not comparable (Excel error/text)`);
if (Object.keys(res.jobCost.unlisted).length) console.log('  labor with no Job Cost Report line:', res.jobCost.unlisted);
const w = res.assemblies.flatMap((r, i) => r.warnings.map(x => `${p.assemblies[i].name} / ${x.section}: ${x.msg}`));
if (w.length) console.log('  warnings:\n   ' + w.slice(0, 15).join('\n   ') + (w.length > 15 ? `\n   ... ${w.length - 15} more` : ''));
process.exitCode = bad ? 1 : 0;
