const label = /(?:grand\s*total|total\s*(?:due|paid|amount)|amount\s*(?:due|paid)|balance\s*due|合[計计共]|總[額额計计]|应付|應付|お支払|税込合計|총액|합계|\btotal\b)/i;
const excluded = /(?:sub\s*total|小[計计]|稅[額额]|消費税|discount|savings|change|cash tendered|tax total)/i;
const amountPattern = /\d{1,3}(?:[ ,.\u00a0\u202f]\d{3})+(?:[.,]\d{1,3})?|\d+(?:[.,]\d{1,3})?/g;

function parseAmount(text) {
  const clean = text.replace(/[\s\u00a0\u202f]/g, "");
  const last = Math.max(clean.lastIndexOf(","), clean.lastIndexOf("."));
  const tail = clean.length - last - 1;
  const fractional = last >= 0 && (tail === 1 || tail === 2);
  const amount = fractional
    ? clean.slice(0, last).replace(/[.,]/g, "") + "." + clean.slice(last + 1)
    : clean.replace(/[.,]/g, "");
  const value = Number(amount);
  return Number.isFinite(value) && value <= 100000000 ? String(value) : "";
}

function amountAtEnd(line) {
  const suffix = line.trim().replace(/\s*(?:[A-Z]{3}|円|元|บาท|[$€£¥￥₩])$/i, "").trim();
  if (/[%％]$/.test(suffix)) return "";
  const match = [...suffix.matchAll(amountPattern)].at(-1);
  if (!match || match.index + match[0].length !== suffix.length || /[/:\d-]/.test(suffix[match.index - 1] ?? "")) return "";
  return parseAmount(match[0]);
}

export function receiptDetailsFromText(source, language) {
  const lines = source.normalize("NFKC").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const title = lines.find((line) => /\p{L}/u.test(line) && !label.test(line) && !excluded.test(line)) ?? "";
  const matches = lines.flatMap((line, index) => {
    if (!label.test(line) || excluded.test(line)) return [];
    const amount = amountAtEnd(line) || amountAtEnd(lines[index + 1] ?? "");
    if (!amount) return [];
    const priority = /(?:grand|due|paid|總[額額計计]|合[計计共]|お支払|총액)/i.test(line) ? 1 : 0;
    return [{ amount, priority, index }];
  });
  matches.sort((a, b) => b.priority - a.priority || b.index - a.index);
  const explicitCode = source.match(/\b(CAD|USD|EUR|GBP|JPY|CNY|HKD|KRW|TWD|THB|AUD|NZD|SGD|VND|MYR|PHP|CHF|INR|IDR|MXN|BRL)\b/i)?.[1]?.toUpperCase();
  const symbolCode = /円/.test(source) || (/[¥￥]/.test(source) && language === "ja") ? "JPY" :
    /[¥￥]/.test(source) && language === "zh-Hans" ? "CNY" : /€/.test(source) ? "EUR" :
    /£/.test(source) ? "GBP" : /₩/.test(source) ? "KRW" : /฿/.test(source) ? "THB" : "";
  return { title: title.slice(0, 120), amount: matches[0]?.amount ?? "", currency: explicitCode ?? symbolCode };
}

export function formatMoney(amount, currency) {
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code",
  }).format(amount);
}

export function paidTotals(receipts) {
  const totals = new Map();
  for (const receipt of receipts) {
    const key = receipt.payerId + "-" + receipt.currency;
    const existing = totals.get(key);
    const precision = new Intl.NumberFormat("en", {
      style: "currency", currency: receipt.currency,
    }).resolvedOptions().maximumFractionDigits;
    const scale = 10 ** Math.max(precision, 2);
    totals.set(key, {
      payerName: receipt.payerName,
      currency: receipt.currency,
      minor: (existing?.minor ?? 0) + Math.round(receipt.amount * scale),
      scale,
    });
  }
  return [...totals.values()].map(({ payerName, currency, minor, scale }) => ({
    payerName, currency, amount: minor / scale,
  }));
}
