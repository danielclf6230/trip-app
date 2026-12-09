export function lineRegion(box, width, height) {
  const x0 = Math.max(0, Math.min(width, box.x0));
  const y0 = Math.max(0, Math.min(height, box.y0));
  const x1 = Math.max(x0, Math.min(width, box.x1));
  const y1 = Math.max(y0, Math.min(height, box.y1));
  return {
    left: 100 * x0 / width, top: 100 * y0 / height,
    width: 100 * (x1 - x0) / width, height: 100 * (y1 - y0) / height,
  };
}

const languageScripts = {
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  "zh-Hant": /\p{Script=Han}/u,
  "zh-Hans": /\p{Script=Han}/u,
  ko: /\p{Script=Hangul}/u,
  th: /\p{Script=Thai}/u,
  ar: /\p{Script=Arabic}/u,
};

export function latinOnlyLine(text, language) {
  const script = languageScripts[language];
  return Boolean(script && !script.test(text) && /\p{Script=Latin}/u.test(text));
}

const japaneseCharacter = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー々・]";
const japaneseSpacing = new RegExp("(" + japaneseCharacter + ")\\s+(?=" + japaneseCharacter + ")", "gu");
const priceAtEnd = /(?:[¥￥$€£₩]\s*\d[\d.,\s]*|\d[\d.,\s]*(?:円|元|圓|[¥￥$€£₩])|(?:^|\s)\d{2,}(?:[.,]\d+)?)\s*$/u;

export function normalizeOcrText(text, language) {
  const normalized = text.normalize("NFKC").trim().replace(/\s+/g, " ");
  return language === "ja" ? normalized.replace(japaneseSpacing, "$1") : normalized;
}

export function withoutPrice(line, language) {
  const normalized = line.text.normalize("NFKC").trim();
  const price = normalized.match(priceAtEnd);
  if (!price) return { ...line, text: normalizeOcrText(line.text, language) };
  const text = normalizeOcrText(normalized.slice(0, price.index).replace(/[\s|:：]+$/u, ""), language);
  if (!text) return { ...line, text };

  // OCR can split a price into several words or join it to the last word.
  const glyphs = (line.words ?? []).flatMap((word) =>
    word.symbols?.length ? word.symbols : [word],
  ).filter((glyph) => glyph.text.trim());
  const priceLength = [...price[0].replace(/\s/g, "")].length;
  let remaining = priceLength;
  let priceIndex = glyphs.length;
  while (priceIndex > 0 && remaining > 0) {
    const glyph = glyphs[--priceIndex];
    remaining -= [...glyph.text.normalize("NFKC").replace(/\s/g, "")].length;
  }
  const priceLeft = glyphs[priceIndex]?.bbox.x0;
  const textRight = glyphs[priceIndex - 1]?.bbox.x1 ?? priceLeft;
  const x1 = Math.min(line.box.x1, priceLeft, textRight);
  const box = x1 > line.box.x0 && remaining <= 0 ? { ...line.box, x1 } : null;
  return { ...line, text, box };
}

export function cleanChineseTranslation(text) {
  return text.replace(/[\p{Script=Latin}][\p{Script=Latin}\-–'’]*(?:\s+[\p{Script=Latin}][\p{Script=Latin}\-–'’]*)*|[\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu, "〔原文〕");
}
