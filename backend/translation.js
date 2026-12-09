import express from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";

const languages = z.enum([
  "en", "yue", "zh-Hant", "zh-Hans", "ja", "ko", "fr", "es", "it", "de",
  "pt", "vi", "th", "id", "ar",
]);
const requestSchema = z.object({
  from: languages.optional(),
  to: languages,
  lines: z.array(z.string().trim().min(1).max(300)).min(1).max(25),
});

export function translationRouter({ fetchTranslation = fetch } = {}) {
  const router = express.Router();
  router.get("/", (_req, res) => {
    res.json({ configured: Boolean(process.env.AZURE_TRANSLATOR_KEY) });
  });
  router.post("/", rateLimit({
    windowMs: 60000,
    limit: 40,
    keyGenerator: (req) => String(req.user.id),
    message: { error: "Too many scans. Pause for a moment before trying again." },
  }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose supported languages and text to translate." });
    const { AZURE_TRANSLATOR_KEY, AZURE_TRANSLATOR_REGION } = process.env;
    if (!AZURE_TRANSLATOR_KEY) return res.status(503).json({ error: "Online translation is not configured." });
    const { from, to, lines } = parsed.data;
    if (from === to) return res.json({ lines });
    const url = new URL("https://api.cognitive.microsofttranslator.com/translate");
    url.search = new URLSearchParams({ "api-version": "3.0", to, ...(from ? { from } : {}) });
    try {
      const response = await fetchTranslation(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Ocp-Apim-Subscription-Key": AZURE_TRANSLATOR_KEY,
          ...(AZURE_TRANSLATOR_REGION ? { "Ocp-Apim-Subscription-Region": AZURE_TRANSLATOR_REGION } : {}),
        },
        body: JSON.stringify(lines.map((text) => ({ Text: text }))),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return res.status(response.status === 429 ? 429 : 502).json({
        error: response.status === 429 ? "Translation is busy. Try again shortly." : "The translation service could not respond.",
      });
      const result = await response.json();
      const translations = result.map((item) => item.translations?.[0]?.text);
      if (translations.length !== lines.length || translations.some((text) => typeof text !== "string")) {
        throw new Error("Unexpected translation reply.");
      }
      res.json({ lines: translations });
    } catch {
      res.status(502).json({ error: "The translation service could not respond." });
    }
  });
  return router;
}
