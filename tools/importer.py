"""
Reads a Workshop Project Estimate workbook (.xlsm / .xlsx) and turns it into
the JSON the web app uses:

  * standards  - Labor Rates and Crews, Standard Material Costs,
                 General Conditions Standard, the default assembly
                 (from the "Assembly TEMPLATE" sheet) and the layout of the
                 "QTY Summary for Job Cost Report" sheet
  * project    - project name / number / steel rate and every assembly sheet

Only the INPUTS are read (what a person types into the workbook). Everything
that the workbook calculates is recalculated by web/js/engine.js.

Needs openpyxl (included with Anaconda).
"""
import re
import sys
import json
import uuid
import warnings

warnings.filterwarnings("ignore")

ARITH = re.compile(r"^[0-9+\-*/().\s eE]+$")
TEMPLATE_SHEET = "Assembly TEMPLATE"
QTY_SHEET = "QTY Summary for Job Cost Report"


def _new_id():
    return uuid.uuid4().hex[:12]


def _is_formula(v):
    return isinstance(v, str) and v.startswith("=")


def _blank(v):
    return v is None or (isinstance(v, str) and v.strip() == "")


def _num_or_none(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    return None


def _text(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v)


class Sheet:
    """Pairs the formula view and the cached-value view of one worksheet."""

    def __init__(self, wf, wv, title):
        self.f = wf[title]
        self.v = wv[title]
        self.title = title

    def raw(self, addr):
        val = self.f[addr].value
        if hasattr(val, "text"):          # ArrayFormula
            val = "=" + str(val.text)
        return val

    def val(self, addr):
        return self.v[addr].value

    def qty_input(self, addr):
        """A quantity the user typed: a number, or simple arithmetic such as =(2.337)/6."""
        raw = self.raw(addr)
        if _is_formula(raw):
            body = raw[1:]
            if ARITH.match(body):
                return "=" + body
            cached = _num_or_none(self.val(addr))
            return cached if cached is not None else None
        if isinstance(raw, (int, float)) and not isinstance(raw, bool):
            return raw
        if isinstance(raw, str):
            s = raw.strip()
            try:
                return float(s) if s else None
            except ValueError:
                return None
        return None

    def override(self, addr, standard):
        """A typed value that replaces a looked-up one. Formulas mean 'use the standard'."""
        raw = self.raw(addr)
        if _is_formula(raw) or _blank(raw):
            return None
        n = _num_or_none(raw)
        if n is None:
            return None
        if standard is not None and isinstance(standard, (int, float)) and abs(n - standard) < 1e-9:
            return None
        return n

    def table(self, prefix):
        """Data rows (row numbers) and first column of the sheet table whose name starts with prefix."""
        best = None
        for t in self.f.tables.values():
            base = re.sub(r"\d+$", "", t.name)
            if base == prefix:
                best = t
                break
        if best is None:
            return None, []
        m = re.match(r"([A-Z]+)(\d+):([A-Z]+)(\d+)", best.ref)
        first, top, bottom = m.group(1), int(m.group(2)), int(m.group(4))
        return first, list(range(top + 1, bottom + 1))


def col_shift(col, n):
    """Column letters shifted right by n."""
    idx = 0
    for ch in col:
        idx = idx * 26 + (ord(ch) - 64)
    idx += n
    out = ""
    while idx:
        idx, r = divmod(idx - 1, 26)
        out = chr(65 + r) + out
    return out


# ---------------------------------------------------------------- standards
def read_standards(wf, wv):
    std = {}

    # Labor rates -----------------------------------------------------------
    s = Sheet(wf, wv, "Labor Rates and Crews")
    rates = []
    _, rows = s.table("LaborRates")
    for r in rows:
        title = s.val(f"B{r}")
        if _blank(title):
            continue
        rates.append({
            "id": s.val(f"A{r}"),
            "title": str(title),
            "monthlyGross": _num_or_none(s.val(f"C{r}")) or 0,
            "payrollFee": _num_or_none(s.val(f"E{r}")) or 0,
            "workDaysPerMonth": _num_or_none(s.val(f"G{r}")) or 0,
            "hoursPerDay": _num_or_none(s.val(f"H{r}")) or 0,
            "holidayDays": _num_or_none(s.val(f"I{r}")) or 0,
            "ptoDays": _num_or_none(s.val(f"J{r}")) or 0,
        })
    std["laborRates"] = rates

    # Class codes -----------------------------------------------------------
    _, rows = s.table("ClassCodes")
    std["classCodes"] = [{"code": _text(s.val(f"A{r}")), "description": _text(s.val(f"B{r}"))}
                         for r in rows if not _blank(s.val(f"A{r}"))]

    # Crews -----------------------------------------------------------------
    first, rows = s.table("Crews")
    hdr_row = rows[0] - 1 if rows else 22
    positions = [str(s.val(f"{c}{hdr_row}")) for c in "BCDEFG"]
    crews = []
    for r in rows:
        num = s.val(f"A{r}")
        if _blank(num):
            continue
        crews.append({
            "crew": num,
            "counts": {positions[i]: (_num_or_none(s.val(f"{c}{r}")) or 0) for i, c in enumerate("BCDEFG")},
        })
    std["crewPositions"] = positions
    std["crews"] = crews

    # Labor types -----------------------------------------------------------
    _, rows = s.table("LaborType")
    std["laborTypes"] = [{
        "item": _text(s.val(f"L{r}")),
        "description": _text(s.val(f"M{r}")),
        "unit": _text(s.val(f"N{r}")),
        "standardCrew": _num_or_none(s.val(f"O{r}")),
    } for r in rows if not _blank(s.val(f"M{r}"))]

    # Standard material costs ----------------------------------------------
    s = Sheet(wf, wv, "Standard Material Costs")
    _, rows = s.table("StandardCost")
    mats = []
    for r in rows:
        name = s.val(f"D{r}")
        if _blank(name):
            continue
        mats.append({
            "category": _text(s.val(f"A{r}")),
            "subcategory": _text(s.val(f"B{r}")),
            "itemCode": _text(s.val(f"C{r}")).strip(),
            "material": _text(name),
            "unit": _text(s.val(f"E{r}")),
            "cutBend": _text(s.val(f"F{r}")),
            "unitCost": _num_or_none(s.val(f"G{r}")) or 0,
            "steelKg": _num_or_none(s.val(f"H{r}")) or 0,
            "co2": _num_or_none(s.val(f"I{r}")) or 0,
            "altValue": _num_or_none(s.val(f"J{r}")),
            "notes": _text(s.val(f"K{r}")),
        })
    std["materials"] = mats

    # General conditions ----------------------------------------------------
    s = Sheet(wf, wv, "General Conditions Standard")
    _, rows = s.table("GeneralCStandard")
    titles = {r["title"] for r in rates}
    gcs = []
    for r in rows:
        desc = s.val(f"C{r}")
        if _blank(desc):
            continue
        pos = _text(s.val(f"F{r}"))
        uses_rate = _is_formula(s.raw(f"G{r}")) and pos in titles
        gcs.append({
            "category": _text(s.val(f"A{r}")),
            "itemCode": _text(s.val(f"B{r}")),
            "description": _text(desc),
            "classCode": _text(s.val(f"D{r}")),
            "unit": _text(s.val(f"E{r}")),
            "position": pos,
            "unitCost": None if uses_rate else (_num_or_none(s.val(f"G{r}")) or 0),
            "co2": _num_or_none(s.val(f"H{r}")) or 0,
            "co2Unit": _text(s.val(f"I{r}")),
        })
    std["generalConditions"] = gcs

    # Settings --------------------------------------------------------------
    std["settings"] = {
        "nssfPct": 0.10,              # Monthly Employer NSSF = 10% of gross
        "crewHoursPerPerson": 9,       # Crew hours / day = crew size x 9
        "hoursPerMeal": 9,             # # of meals = total hours / 9
        "hoursPerWeek": 54,            # # of weeks = install hours / 54
        "qSourceFeePct": 0.09,
        "qSourceVat": 1.18,
    }

    if TEMPLATE_SHEET in wf.sheetnames:
        std["assemblyTemplate"] = read_assembly(Sheet(wf, wv, TEMPLATE_SHEET), std, template=True)
    if QTY_SHEET in wf.sheetnames:
        std["jobCostLayout"] = read_job_cost_layout(Sheet(wf, wv, QTY_SHEET))
    return std


# ----------------------------------------------------------------- assembly
def _gc_lookup(std, desc):
    for g in std["generalConditions"]:
        if g["description"] == desc:
            return g
    return None


def _gc_std_cost(std, g):
    if g is None:
        return None
    if g["unitCost"] is not None:
        return g["unitCost"]
    return None   # labor-rate based: never treat typed values as equal


def _material_lookup(std, name):
    for m in std["materials"]:
        if m["material"] == name:
            return m
    return None


def read_assembly(s, std, template=False):
    a = {
        "id": _new_id(),
        "name": s.title if not template else "Assembly 1",
        "tag": _text(s.val("E7")),
        "description": _text(s.val("E8")),
        "qty": s.qty_input("E9") if s.qty_input("E9") is not None else 1,
        "kmSupplier": s.qty_input("CC5"),
        "kmJobsite": s.qty_input("CC6"),
    }

    def materials(prefix, c0):
        first, rows = s.table(prefix)
        out = []
        if first is None:
            return out
        col = lambda k: col_shift(first, k)
        for r in rows:
            mat = s.val(f"{col(2)}{r}")
            qty = s.qty_input(f"{col(4)}{r}")
            if _blank(mat) and qty is None:
                continue
            m = _material_lookup(std, _text(mat))
            out.append({
                "id": _new_id(),
                "category": _text(s.val(f"{col(0)}{r}")),
                "subcategory": _text(s.val(f"{col(1)}{r}")),
                "material": _text(mat),
                "qty": qty,
                "unitCost": s.override(f"{col(8)}{r}", m["unitCost"] if m else None),
                "totalQty": s.override(f"{col(6)}{r}", None),
                "cuts": s.qty_input(f"{col(11)}{r}"),
                "bends": s.qty_input(f"{col(12)}{r}"),
                "notes": _text(s.val(f"{col(17)}{r}")),
            })
        return out

    a["mfrMaterials"] = materials("MFR_Materials", "K")
    a["instMaterials"] = materials("INST_Materials", "AS")

    def labor(prefix):
        first, rows = s.table(prefix)
        out = []
        if first is None:
            return out
        col = lambda k: col_shift(first, k)
        for r in rows:
            desc = s.val(f"{col(0)}{r}")
            crew = s.val(f"{col(4)}{r}")
            q = s.qty_input(f"{col(2)}{r}")
            d = s.qty_input(f"{col(5)}{r}")
            if _blank(desc) and _blank(crew) and q is None and d is None:
                continue
            out.append({"id": _new_id(), "description": _text(desc), "qty": q,
                        "crew": _text(crew), "crewDays": d})
        return out

    a["mfrLabor"] = labor("MFR_Labor")
    a["instLabor"] = labor("InstallLabor")

    a["mfrPayrollPct"] = _num_or_none(s.val("AI9")) or 0
    a["mfrMealCost"] = _num_or_none(s.val("AI10")) or 0
    a["instPayrollPct"] = _num_or_none(s.val("BQ9")) or 0
    a["instAllowancePerWeek"] = _num_or_none(s.val("BQ10")) or 0
    a["instMealCost"] = _num_or_none(s.val("BQ11")) or 0

    def outsource(prefix):
        first, rows = s.table(prefix)
        out = []
        if first is None:
            return out
        col = lambda k: col_shift(first, k)
        for r in rows:
            raw_q = s.raw(f"{col(2)}{r}")
            kind = "other"
            if _is_formula(raw_q) and "Cuts/Assembly" in raw_q:
                kind = "cuts"
            elif _is_formula(raw_q) and "Bends/Assembly" in raw_q:
                kind = "bends"
            out.append({
                "id": _new_id(),
                "kind": kind,
                "category": _text(s.val(f"{col(0)}{r}")),
                "subcategory": _text(s.val(f"{col(1)}{r}")),
                "qty": None if kind != "other" else s.qty_input(f"{col(2)}{r}"),
                "totalQty": s.override(f"{col(4)}{r}", None),
                "unit": _text(s.val(f"{col(3)}{r}")),
                "unitCost": _num_or_none(s.val(f"{col(5)}{r}")) or 0,
            })
        return out

    a["mfrOutsource"] = outsource("MFROutsource")
    a["instOutsource"] = outsource("INST_Outsource")

    def gc_rows(rows):
        out = []
        for r in rows:
            desc = s.val(f"CB{r}")
            if _blank(desc):
                continue
            g = _gc_lookup(std, _text(desc))
            q = s.raw(f"CC{r}")
            out.append({
                "id": _new_id(),
                "description": _text(desc),
                "qty": None if (isinstance(q, str) and q.strip() == "-") else s.qty_input(f"CC{r}"),
                "unitCost": s.override(f"CE{r}", _gc_std_cost(std, g)),
            })
        return out

    a["mfrTransport"] = gc_rows(s.table("MFR_Transport")[1])
    a["mfrTools"] = gc_rows(range(17, 23))
    a["instTransport"] = gc_rows(s.table("InstallTransport")[1])
    a["instLodging"] = gc_rows(s.table("InstallLodging")[1])
    a["instTools"] = gc_rows(range(44, 50))

    def oh_rows(prefix):
        out = []
        for r in s.table(prefix)[1]:
            desc = s.val(f"CB{r}")
            if _blank(desc):
                continue
            g = _gc_lookup(std, _text(desc))
            out.append({
                "id": _new_id(),
                "description": _text(desc),
                "qty": s.qty_input(f"CC{r}"),
                "mhrPerUnit": s.qty_input(f"CE{r}"),
                "rate": s.override(f"CG{r}", _gc_std_cost(std, g)),
            })
        return out

    a["ohLabor"] = oh_rows("DirectOH_Labor")
    a["ohSponsor"] = oh_rows("DirectOH_LaborSponsorship")

    eq = []
    for r in s.table("DirectOH_EquipmentSponsorship")[1]:
        desc = s.val(f"CB{r}")
        if _blank(desc):
            continue
        g = _gc_lookup(std, _text(desc))
        eq.append({"id": _new_id(), "description": _text(desc), "qty": s.qty_input(f"CC{r}"),
                   "unitCost": s.override(f"CE{r}", _gc_std_cost(std, g))})
    a["equipSponsor"] = eq

    ind = []
    for r in s.table("IndirectOH_Sponsor")[1]:
        if _blank(s.val(f"CB{r}")):
            continue
        ind.append({"id": _new_id(), "code": _text(s.val(f"CA{r}")),
                    "description": _text(s.val(f"CB{r}")),
                    "pct": _num_or_none(s.val(f"CC{r}")) or 0})
    a["indirectOH"] = ind
    a["emiOfficePct"] = _num_or_none(s.val("CC107")) or 0
    return a


EXPECTED_CELLS = {
    "MFR_Mat_Total": "E12", "MFR_Mat_CarbTotal": "F12", "MFR_Mat_SteelTotal": "G12",
    "INST_Mat_Total": "E18", "INST_Mat_CarbTotal": "F18", "INST_Mat_SteelTotal": "G18",
    "MFR_Meals": "E17", "INST_Meals": "E23",
    "MFR_Labor": "E24", "INST_Labor": "E25", "MFR_Outsource": "E26", "INST_Outsource": "E27",
    "MFR_Transport": "E29", "MFR_Tools": "E30", "INST_Tranport": "E31", "INST_Lodging": "E32",
    "INST_Tools": "E33", "OH_Labor_Paid": "E34", "OH_Labor_Sponsor": "E35",
    "OH_Plant_Sponsor": "E36", "Indirect_OH_Sponsor": "E37", "TOTAL_COST": "F38",
    "Total_Carbon": "F42", "Standard_Market_Cost": "F40",
    "Office_Supplies": "CC115", "Air_Time": "CC116", "Mobile_Money": "CC117", "Lodging": "CC118",
    "Transport_Personnel": "CC119", "Trucking": "CC120", "OutofTown_Allowance": "CC121",
    "Small_Tools": "CC122", "Tool_Repair": "CC123", "PPE": "CC124", "Fuel1": "CC125",
    "Fuel2": "CC126", "Crane_Rental": "CC127", "Equipment_Rental": "CC128",
    "Equipment_Usage_Fee": "CC129",
}


# --------------------------------------------------------- job cost layout
def read_job_cost_layout(s):
    """Turns the left part (columns A and D) of the QTY Summary sheet into a list of lines."""
    lines = []
    for r in range(5, 141):
        label = s.val(f"A{r}")
        f = s.raw(f"D{r}")
        f = f if isinstance(f, str) else ""
        lab = _text(label)
        line = {"row": r, "label": lab}
        if r == 5:
            line["type"] = "header"
        elif "ANCHORARRAY(D141)" in f:
            line["type"] = "materialsTotal"
        elif re.search(r"AssemblyData\[(\w+)\]", f) and "LaborMaster" not in f and "-SUM(" not in f:
            line["type"] = "fields"
            line["fields"] = re.findall(r"AssemblyData\[(\w+)\]", f)
        elif "Summary!E22:E23" in f:
            line["type"] = "fields"
            line["fields"] = ["MFR_Outsource", "INST_Outsource"]
        elif "-SUM(LaborMaster" in f:
            line["type"] = "payroll"
        elif "DirectOHLaborMaster" in f:
            line["type"] = "ohItem"
            line["code"] = lab[:6]
            line["regOnly"] = "MID(" in f
        elif "LaborMaster" in f:
            line["laborType"] = "INST" if '"INST"' in f else "MFR"
            line["type"] = "labor"
            if "MID(A%d,3,4)-1" % r in f:
                line["code"] = "PL" + str(int(lab[2:6]) - 1).zfill(4)
            else:
                line["code"] = lab[:6]
            line["regOnly"] = 'MID(A%d,8,1)="R"' % r in f
        elif f.startswith("=SUM(D") or re.fullmatch(r"=D\d+(\+D\d+)+", f):
            line["type"] = "sum"
            rows = []
            for a_, b_ in re.findall(r"D(\d+):D(\d+)", f):
                rows += list(range(int(a_), int(b_) + 1))
            rest = re.sub(r"D\d+:D\d+", "", f)
            rows += [int(x) for x in re.findall(r"D(\d+)", rest)]
            line["rows"] = rows
        elif lab:
            line["type"] = "section"
        else:
            line["type"] = "blank"
        if line["type"] == "blank" and lines and lines[-1]["type"] == "blank":
            continue
        lines.append(line)
    # The sorted standard-material list starts at row 141 (a spilled array)
    lines.append({"row": 141, "label": "", "type": "materials"})
    return lines


# ------------------------------------------------------------------ project
def is_assembly_sheet(sheet):
    try:
        return sheet["CA114"].value == "Misc Totals"
    except Exception:
        return False


def read_workbook(path, with_expected=False):
    import openpyxl
    wf = openpyxl.load_workbook(path, keep_vba=False)
    wv = openpyxl.load_workbook(path, data_only=True, keep_vba=False)
    std = read_standards(wf, wv)
    project = {
        "id": _new_id(),
        "name": _text(wv["Summary"]["E4"].value) if "Summary" in wv.sheetnames else "",
        "number": _text(wv["Summary"]["E5"].value) if "Summary" in wv.sheetnames else "",
        "steelRate": (_num_or_none(wv["Summary"]["J8"].value) if "Summary" in wv.sheetnames else None) or 12000,
        "calcMode": "corrected",
        "assemblies": [],
        "standards": std,
    }
    for title in wf.sheetnames:
        if title == TEMPLATE_SHEET or not is_assembly_sheet(wf[title]):
            continue
        s = Sheet(wf, wv, title)
        a = read_assembly(s, std)
        if with_expected:
            exp = {}
            for k, addr in EXPECTED_CELLS.items():
                exp[k] = s.val(addr)
            a["_expected"] = exp
        project["assemblies"].append(a)
    if with_expected:
        if QTY_SHEET in wv.sheetnames:
            q = wv[QTY_SHEET]
            project["_expectedJobCost"] = {str(r): q[f"D{r}"].value for r in range(6, 141)}
            mats = {}
            r = 141
            while q[f"A{r}"].value is not None:
                mats[_text(q[f"A{r}"].value)] = [q[f"B{r}"].value, q[f"C{r}"].value, q[f"D{r}"].value]
                r += 1
            project["_expectedMaterials"] = mats
        if "Summary" in wv.sheetnames:
            project["_expectedSummary"] = {c: wv["Summary"][c].value for c in ("E7", "E8", "E14", "E20", "E21", "E33", "E34", "E36", "E38")}
    return project


if __name__ == "__main__":
    # python importer.py workbook.xlsm [out.json] [--expected]
    args = [x for x in sys.argv[1:] if not x.startswith("--")]
    proj = read_workbook(args[0], with_expected="--expected" in sys.argv)
    text = json.dumps(proj, indent=1, default=str)
    if len(args) > 1:
        with open(args[1], "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        print(text)
