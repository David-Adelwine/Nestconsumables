const receiptLabel = /^(?:(?:sales|tax|vat|fuel)\s+)?(?:receipt|invoice|ticket|facture|reçu)\b(?:\s*(?:number\b|num[ée]ro\b|id\b|no\b\.?|n[°º]|#))?\s*[:#.]?\s*(.*)$/i;
const totalLabel = /^(?:(?:grand\s+)?total(?:\s+(?:ttc|amount(?:\s+(?:paid|due))?|paid|due|à payer))?|amount\s+(?:paid|due)|montant\s+(?:total|payé)|net\s+à\s+payer)\b\s*[:=]?\s*(.*)$/i;
const currency = /(?:\bGH\s*[₵¢]|\b(?:ghs|ghc|xof|xaf|ngn|rwf|kes|usd|eur|fcfa|cfa|frw|ksh)\b|[₵₦€$])/gi;
const currencyAliases: Record<string, string> = {
  GHC: "GHS", "GH₵": "GHS", "GH¢": "GHS", "₵": "GHS", "₦": "NGN", "€": "EUR", FRW: "RWF", KSH: "KES",
};

function normalizeReceiptNumber(value: string) {
  return value.toLowerCase().replace(/\s+/g, "");
}

function parseReceiptNumber(value: string) {
  const number = value.replace(/\s*([./-])\s*/g, "$1");
  if (/^(?:date|time|vat|tax|total)\b/i.test(number) ||
    !/^(?:[a-z]{1,12} )?[a-z0-9][a-z0-9./-]{0,66}$/i.test(number) ||
    !/\d/.test(number) ||
    /^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(number)) return null;
  return number;
}

function parseTotalCents(value: string) {
  const compact = value.replace(currency, "").replace(/^\s*\(\s*\)\s*:?/, "").replace(/\s+/g, "");
  const decimal = compact.match(/[.,](\d{1,2})$/);
  const integer = decimal ? compact.slice(0, -decimal[0].length) : compact;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)$/.test(integer)) return null;
  const cents = Number(integer.replace(/[.,]/g, "")) * 100 +
    Number(decimal?.[1].padEnd(2, "0") ?? 0);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 99_999_999_999_999 ? cents : null;
}

type ReceiptReading =
  | { ok: true; receiptNumber: string; receiptNumberKey: string; totalCents: number }
  | { ok: false; error: string };

export function readReceiptFields(text: string, confidence: number, expectedCurrency?: string): ReceiptReading {
  if (!Number.isFinite(confidence) || confidence < 55) {
    return { ok: false, error: "The receipt photo is unclear. Retake it in good light with the full receipt visible." };
  }

  const lines = text.normalize("NFKC").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const numbers = new Map<string, string>();
  const totals = new Set<number>();
  const printedCurrencies = new Set<string>();

  for (const [index, line] of lines.entries()) {
    const receipt = line.match(receiptLabel);
    const total = line.match(totalLabel);
    if (receipt) {
      const number = parseReceiptNumber(receipt[1] || lines[index + 1] || "");
      if (number) numbers.set(normalizeReceiptNumber(number), number);
    }
    if (total) {
      const value = total[1] || lines[index + 1] || "";
      const cents = parseTotalCents(value);
      if (cents === null) continue;
      totals.add(cents);
      for (const match of value.match(currency) ?? []) {
        const code = match.toUpperCase().replace(/\s/g, "");
        // These shared signs and abbreviations do not identify a single currency.
        if (!["$", "CFA", "FCFA"].includes(code)) printedCurrencies.add(currencyAliases[code] ?? code);
      }
    }
  }

  const [number] = numbers.entries();
  if (numbers.size !== 1 || !number) {
    return { ok: false, error: "The scan could not identify one receipt number. Retake the photo with the receipt number clearly visible." };
  }
  const [totalCents] = totals;
  if (totals.size !== 1 || totalCents === undefined) {
    return { ok: false, error: "The scan could not identify one final total. Retake the photo with the full receipt and final total clearly visible." };
  }
  if (expectedCurrency && [...printedCurrencies].some((code) => code !== expectedCurrency.toUpperCase())) {
    return { ok: false, error: `The currency printed on the receipt does not match this quarter’s currency (${expectedCurrency}). Check the selected quarter and receipt photo.` };
  }
  return { ok: true, receiptNumber: number[1], receiptNumberKey: number[0], totalCents };
}
