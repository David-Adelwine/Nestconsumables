import type { XlsxRow, XlsxSheet } from "@/lib/expenses/xlsx-reader";

export type WorkbookDetail = {
  sourceRow: number;
  department: string;
  spendType: string;
  glCode: string;
  lineType: string;
  description: string;
  unit: string;
  quantity: number | null;
  unitCost: number | null;
  amount: number | null;
  vendorName: string;
  itemCode: string;
  isPurchase: boolean;
};

export function normalizeWorkbookText(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function parseWorkbookAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = String(value ?? "").trim();
  if (!raw || /no costs provided/i.test(raw) || /^[-–—]$/.test(raw)) return null;
  const negative = /^\(.*\)$/.test(raw);
  const numeric = raw.replace(/[(),\s]/g, "").replace(/[^\d.+-]/g, "");
  if (!numeric || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(numeric)) return null;
  const parsed = Number(numeric);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -Math.abs(parsed) : parsed;
}

export function parseWorkbookPeriod(sheets: XlsxSheet[], nestSheetNames?: string[]) {
  const candidates = new Set<string>();
  const allowedNames = nestSheetNames
    ? new Set(nestSheetNames.map((name) => normalizeWorkbookText(name)))
    : null;
  for (const sheet of sheets) {
    if (allowedNames
      ? !allowedNames.has(normalizeWorkbookText(sheet.name))
      : !/^gh\s*[-_ ]?\s*3$/i.test(sheet.name.trim())) continue;
    for (const row of sheet.rows.slice(0, 14)) {
      const text = row.cells.filter(Boolean).join(" ");
      const patterns = [
        /\bQ\s*([1-4])\s*[-,/ ]?\s*(20\d{2})\b/gi,
        /\b(20\d{2})\s*[-,/ ]?\s*Q\s*([1-4])\b/gi,
      ];
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
          const quarter = pattern.source.startsWith("\\bQ") ? match[1] : match[2];
          const year = pattern.source.startsWith("\\bQ") ? match[2] : match[1];
          candidates.add(`${year}-Q${quarter}`);
        }
      }
    }
  }
  return [...candidates];
}

function periodsFromRows(rows: XlsxRow[]) {
  const candidates = new Set<string>();
  const patterns = [
    /\bQ\s*([1-4])\s*[-,/ ]?\s*(20\d{2})\b/gi,
    /\b(20\d{2})\s*[-,/ ]?\s*Q\s*([1-4])\b/gi,
  ];
  for (const row of rows) {
    const text = row.cells.filter(Boolean).join(" ");
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const quarter = pattern.source.startsWith("\\bQ") ? match[1] : match[2];
        const year = pattern.source.startsWith("\\bQ") ? match[2] : match[1];
        candidates.add(`${year}-Q${quarter}`);
      }
    }
  }
  return [...candidates];
}

function periodsFromText(text: string) {
  return periodsFromRows([{ rowNumber: 1, cells: [text] }]);
}

export type WorkbookPeriodResolution = {
  period: string | null;
  source: string | null;
  candidates: string[];
  conflictSource: "financial summary" | "workbook file name" | "nest tabs" | null;
  tabPeriods: Array<{ sheetName: string; periods: string[] }>;
  warnings: string[];
};

export function resolveWorkbookPeriod(
  sheets: XlsxSheet[],
  nestSheetNames: string[],
  fileName: string,
): WorkbookPeriodResolution {
  const allowedNestNames = new Set(nestSheetNames.map(normalizeWorkbookText));
  const tabPeriods = sheets
    .filter((sheet) => allowedNestNames.has(normalizeWorkbookText(sheet.name)))
    .map((sheet) => ({ sheetName: sheet.name, periods: periodsFromRows(sheet.rows.slice(0, 14)) }));
  const summarySheets = sheets.filter((sheet) => /financial summary/i.test(sheet.name));
  const summaryPeriods = [...new Set(summarySheets.flatMap((sheet) => periodsFromRows(sheet.rows.slice(0, 14))))];
  const filePeriods = periodsFromText(fileName);
  const nestPeriods = [...new Set(tabPeriods.flatMap(({ periods }) => periods))];

  let period: string | null = null;
  let source: string | null = null;
  let candidates: string[] = [];
  let conflictSource: WorkbookPeriodResolution["conflictSource"] = null;

  if (summaryPeriods.length > 1) {
    candidates = summaryPeriods;
    conflictSource = "financial summary";
  } else if (summaryPeriods.length === 1) {
    [period] = summaryPeriods;
    source = summarySheets.find((sheet) => periodsFromRows(sheet.rows.slice(0, 14)).includes(period!))?.name ?? "financial summary";
  } else if (filePeriods.length > 1) {
    candidates = filePeriods;
    conflictSource = "workbook file name";
  } else if (filePeriods.length === 1) {
    [period] = filePeriods;
    source = "workbook file name";
  } else if (nestPeriods.length > 1) {
    candidates = nestPeriods;
    conflictSource = "nest tabs";
  } else if (nestPeriods.length === 1) {
    [period] = nestPeriods;
    source = "nest tabs";
  }

  const warnings = period
    ? tabPeriods
      .filter(({ periods }) => periods.some((tabPeriod) => tabPeriod !== period))
      .map(({ sheetName, periods }) => `${sheetName}: tab label ${periods.join(", ")} differs from the consolidated period ${period}; the consolidated period will be used.`)
    : [];
  if (period && source !== "workbook file name" && filePeriods.some((filePeriod) => filePeriod !== period)) {
    warnings.push(`Workbook file name indicates ${filePeriods.join(", ")}; the consolidated period ${period} from ${source} will be used.`);
  }

  return { period, source, candidates, conflictSource, tabPeriods, warnings };
}

function findHeaderIndexes(cells: string[]) {
  const normalized = cells.map(normalizeWorkbookText);
  const find = (...labels: string[]) =>
    normalized.findIndex((cell) => labels.includes(cell));

  const department = find("department");
  const glCode = find("gl code", "gl", "gl account");
  const spendType = find("category", "spend type", "expense category");
  const lineType = find("type", "line type", "request type");
  const description = find("description", "item description", "item name");
  const unit = find("unit measure", "unit", "uom");
  const quantity = find("proposed quantity", "quantity", "qty");
  const amount = find("total cost", "planned amount", "amount");
  const vendor = find("vendor name", "selected vendor", "vendor");
  const unitCost = find("unit cost", "planned unit cost");
  const itemCode = find("item code", "item number", "sku", "item id");

  if (
    department < 0 || glCode < 0 || spendType < 0 || lineType < 0 ||
    description < 0 || unit < 0 || quantity < 0 || amount < 0
  ) return null;

  return { department, glCode, spendType, lineType, description, unit, quantity, amount, vendor, unitCost, itemCode };
}

function rowValue(row: XlsxRow, index: number) {
  return index < 0 ? "" : String(row.cells[index] ?? "").trim();
}

export function parseNestDetailRows(sheet: XlsxSheet): WorkbookDetail[] {
  const parsed: WorkbookDetail[] = [];
  let header: ReturnType<typeof findHeaderIndexes> = null;

  for (const row of sheet.rows) {
    const nextHeader = findHeaderIndexes(row.cells);
    if (nextHeader) {
      header = nextHeader;
      continue;
    }
    if (!header) continue;

    const description = rowValue(row, header.description);
    const lineType = rowValue(row, header.lineType);
    const spendType = rowValue(row, header.spendType);
    const quantity = parseWorkbookAmount(row.cells[header.quantity]);
    const amount = parseWorkbookAmount(row.cells[header.amount]);
    if (!description || (!lineType && !spendType && quantity === null && amount === null)) continue;

    parsed.push({
      sourceRow: row.rowNumber,
      department: rowValue(row, header.department),
      spendType,
      glCode: rowValue(row, header.glCode),
      lineType,
      description,
      unit: rowValue(row, header.unit),
      quantity,
      unitCost: parseWorkbookAmount(row.cells[header.unitCost]),
      amount,
      vendorName: rowValue(row, header.vendor),
      itemCode: rowValue(row, header.itemCode),
      isPurchase: /^(purchase|purchase order|buy|procurement)$/i.test(lineType),
    });
  }

  return parsed;
}

export function findNestSheet(sheets: XlsxSheet[], nestCode: string) {
  const expected = normalizeWorkbookText(nestCode).replace(/[^a-z0-9]/g, "");
  return sheets.find(
    (sheet) => normalizeWorkbookText(sheet.name).replace(/[^a-z0-9]/g, "") === expected,
  ) ?? null;
}

export function readSummaryTotals(
  sheets: XlsxSheet[],
  nestCode: string,
  spendTypes: string[],
) {
  const summary = sheets.find((sheet) => /financial summary/i.test(sheet.name));
  if (!summary) return { sheetName: null, totals: {} as Record<string, number | null> };

  let nestColumn = -1;
  let headerRow = -1;
  for (const row of summary.rows.slice(0, 10)) {
    const index = row.cells.findIndex(
      (value) => normalizeWorkbookText(value).replace(/[^a-z0-9]/g, "") ===
        normalizeWorkbookText(nestCode).replace(/[^a-z0-9]/g, ""),
    );
    if (index >= 0) {
      nestColumn = index;
      headerRow = row.rowNumber;
      break;
    }
  }

  const totals: Record<string, number | null> = {};
  if (nestColumn < 0) {
    for (const type of spendTypes) totals[type] = null;
    return { sheetName: summary.name, totals };
  }

  const rowLabels = new Map<string, XlsxRow>();
  for (const row of summary.rows) {
    if (row.rowNumber <= headerRow) continue;
    const label = normalizeWorkbookText(row.cells[1]);
    if (label) rowLabels.set(label, row);
  }

  for (const type of spendTypes) {
    const label = /one[ -]?off/i.test(type)
      ? "one-off nest cogs"
      : /recurr/i.test(type)
        ? "recurring nest cogs"
        : null;
    const row = label ? rowLabels.get(label) : null;
    totals[type] = row ? parseWorkbookAmount(row.cells[nestColumn]) : null;
  }

  return { sheetName: summary.name, totals };
}
