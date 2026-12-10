import express from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";

const languages = z.enum([
  "en", "zh-Hant", "zh-Hans", "ja", "ko", "fr", "es", "it", "de",
  "pt", "vi", "th", "id", "ar",
]);
const requestSchema = z.object({
  from: languages.or(z.literal("yue")).optional(),
  to: languages.or(z.literal("yue")),
  lines: z.array(z.string().trim().min(1).max(300)).min(1).max(25),
});
const photoSchema = z.object({
  language: languages,
  image: z.string().max(2000000).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/),
});
const chineseCodes = { "zh-Hant": "zh-TW", "zh-Hans": "zh-CN" };
const lineBreaks = new Set(["EOL_SURE_SPACE", "LINE_BREAK", "HYPHEN"]);
const wordBreaks = new Set(["SPACE", "SURE_SPACE"]);

function glyphBox(vertices) {
  if (!Array.isArray(vertices) || vertices.length < 4) return null;
  const xs = vertices.map(({ x = 0 }) => x);
  const ys = vertices.map(({ y = 0 }) => y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function readParagraph(paragraph) {
  const lines = [];
  let text = "";
  let glyphs = [];
  function finishLine() {
    if (glyphs.length && /\p{L}/u.test(text)) {
      lines.push({
        text: text.trim(),
        box: {
          x0: Math.min(...glyphs.map(({ bbox }) => bbox.x0)),
          y0: Math.min(...glyphs.map(({ bbox }) => bbox.y0)),
          x1: Math.max(...glyphs.map(({ bbox }) => bbox.x1)),
          y1: Math.max(...glyphs.map(({ bbox }) => bbox.y1)),
        },
        words: glyphs,
      });
    }
    text = "";
    glyphs = [];
  }
  for (const word of paragraph.words ?? []) {
    for (const symbol of word.symbols ?? []) {
      const boundary = symbol.property?.detectedBreak;
      if (boundary?.isPrefix && lineBreaks.has(boundary.type)) finishLine();
      if (boundary?.isPrefix && wordBreaks.has(boundary.type)) text += " ";
      text += symbol.text ?? "";
      const bbox = glyphBox(symbol.boundingBox?.vertices);
      if (bbox && symbol.text) glyphs.push({ text: symbol.text, bbox });
      if (!boundary?.isPrefix && wordBreaks.has(boundary?.type)) text += " ";
      if (!boundary?.isPrefix && lineBreaks.has(boundary?.type)) finishLine();
    }
  }
  finishLine();
  return lines;
}

async function callGoogle(fetchGoogle, url, key, payload) {
  const response = await fetchGoogle(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Object.assign(new Error("Google API request failed"), { status: response.status });
  return response.json();
}

function googleError(res, error, message) {
  if (error.status === 429) return res.status(429).json({ error: "Google's service is busy or the quota was reached. Try again later." });
  if (error.status === 403 || error.status === 401) {
    return res.status(502).json({ error: "Google rejected the request. Check the API key restrictions and billing." });
  }
  return res.status(502).json({ error: message });
}

function scanLimit(limit) {
  return rateLimit({
    windowMs: 60000,
    limit,
    keyGenerator: (req) => String(req.user.id),
    message: { error: "Too many scans. Pause for a moment before trying again." },
  });
}

export function translationRouter({ canTranslate, fetchGoogle = fetch }) {
  const router = express.Router();
  router.use(async (req, res, next) => {
    const requestedTrip = req.query.tripId;
    // Older app builds omit the trip ID. Use their server-selected trip.
    const tripId = requestedTrip === undefined ? null : Number(requestedTrip);
    if (requestedTrip !== undefined && (typeof requestedTrip !== "string" ||
        !Number.isSafeInteger(tripId) || tripId < 1)) {
      return res.status(400).json({ error: "Choose a valid trip." });
    }
    res.set("Cache-Control", "no-store");
    if (!(await canTranslate(req.user.id, tripId))) {
      return res.status(403).json({ error: "Translation is available to group owners on trips they belong to." });
    }
    next();
  });
  router.get("/", (_req, res) => {
    const configured = Boolean(process.env.GOOGLE_CLOUD_API_KEY);
    res.json({ configured, cloudOcr: configured });
  });

  router.post("/photo", scanLimit(6), async (req, res) => {
    const key = process.env.GOOGLE_CLOUD_API_KEY;
    if (!key) return res.status(503).json({ error: "Google photo scanning is not configured." });
    const parsed = photoSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose a supported language and a smaller photo." });
    const { language, image } = parsed.data;
    try {
      const result = await callGoogle(fetchGoogle, "https://vision.googleapis.com/v1/images:annotate", key, {
        requests: [{
          image: { content: image },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          imageContext: { languageHints: [language] },
        }],
      });
      const annotation = result.responses?.[0];
      if (!annotation || annotation.error) throw new Error("Unexpected Vision response");
      const lines = (annotation.fullTextAnnotation?.pages ?? [])
        .flatMap((page) => page.blocks ?? [])
        .flatMap((block) => block.paragraphs ?? [])
        .flatMap(readParagraph)
        .filter(({ box }) => box.x1 > box.x0 && box.y1 > box.y0)
        .sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0)
        .slice(0, 100);
      res.json({ lines });
    } catch (error) {
      return googleError(res, error, "Google could not read this photo. Try again.");
    }
  });

  router.post("/", scanLimit(40), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose supported languages and text to translate." });
    const key = process.env.GOOGLE_CLOUD_API_KEY;
    if (!key) return res.status(503).json({ error: "Online translation is not configured." });
    const { from, to, lines } = parsed.data;
    if (from === to) return res.json({ lines });
    try {
      const result = await callGoogle(fetchGoogle, "https://translation.googleapis.com/language/translate/v2", key, {
        q: lines,
        target: chineseCodes[to] ?? to,
        ...(from ? { source: chineseCodes[from] ?? from } : {}),
        format: "text",
      });
      const translations = result.data?.translations?.map(({ translatedText }) => translatedText);
      if (translations?.length !== lines.length || translations.some((text) => typeof text !== "string")) {
        throw new Error("Unexpected translation reply.");
      }
      res.json({ lines: translations });
    } catch (error) {
      return googleError(res, error, "Google could not translate the text. Try again.");
    }
  });
  return router;
}
