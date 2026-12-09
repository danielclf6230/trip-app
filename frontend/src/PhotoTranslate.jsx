import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { translateLines, translationStatus } from "./api";
import { createOcrWorker, defaultOcrLanguage, fileCanvas, ocrLanguages, recognizeImage } from "./ocr";
import { latinOnlyLine, lineRegion } from "./translationFrame";

const unreadableTranslations = {
  "zh-Hant": "未能翻譯",
  "zh-Hans": "未能翻译",
  ja: "翻訳できません",
  ko: "번역할 수 없음",
};
const photoLanguages = ocrLanguages.map((language) => language.code === "zh-Hant"
  ? { ...language, label: "Chinese (繁體)" } : language);

function detectedLines(data) {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  ).filter((line) => /\p{L}/u.test(line.text) && line.confidence >= 40)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)
    .slice(0, 25)
    .map((line) => ({ text: line.text.trim().slice(0, 300), box: line.bbox }));
}

async function rereadLatinLines(worker, image, lines, language, signal) {
  const candidates = lines.filter((line) => latinOnlyLine(line.text, language)).slice(0, 10);
  if (!candidates.length) return;
  const { PSM } = await import("tesseract.js");
  signal.throwIfAborted();
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
  for (const line of candidates) {
    const { x0, y0, x1, y1 } = line.box;
    const pad = Math.max(3, Math.round((y1 - y0) / 4));
    const left = Math.max(0, x0 - pad);
    const top = Math.max(0, y0 - pad);
    const width = Math.min(image.width, x1 + pad) - left;
    const height = Math.min(image.height, y1 + pad) - top;
    if (width < 3 || height < 3) continue;
    const scale = Math.min(3, Math.max(1, 58 / height));
    const crop = Object.assign(document.createElement("canvas"), {
      width: Math.ceil(width * scale), height: Math.ceil(height * scale),
    });
    crop.getContext("2d").drawImage(image, left, top, width, height, 0, 0, crop.width, crop.height);
    const result = await recognizeImage(worker, crop, signal);
    const text = result.text.trim().replace(/\s+/g, " ").slice(0, 300);
    if (result.confidence >= 45 && /\p{L}/u.test(text) && !latinOnlyLine(text, language)) {
      line.text = text;
    }
  }
}

async function translationsFor(from, to, online, lines, signal) {
  if (from === to) return lines;
  if (online) return (await translateLines(from, to, lines, signal)).lines;
  const pair = { sourceLanguage: from, targetLanguage: to };
  const browserTranslator = globalThis.Translator;
  if (browserTranslator && await browserTranslator.availability(pair) !== "unavailable") {
    const engine = await browserTranslator.create({ ...pair, signal });
    try {
      return await Promise.all(lines.map((text) => engine.translate(text, { signal })));
    } finally {
      engine.destroy();
    }
  }
  throw new Error("Online translation is unavailable. Try again shortly.");
}

export default function PhotoTranslate({ trip }) {
  const [from, setFrom] = useState(() => defaultOcrLanguage(trip));
  const [to, setTo] = useState(() => defaultOcrLanguage(trip) === "zh-Hant" ? "en" : "zh-Hant");
  const [online, setOnline] = useState(null);
  const [file, setFile] = useState(null);
  const [image, setImage] = useState(null);
  const [lines, setLines] = useState([]);
  const [activeLine, setActiveLine] = useState(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const preview = useRef(null);
  const lineDialog = useRef(null);
  const attempt = useRef(null);

  useEffect(() => {
    let alive = true;
    translationStatus().then(({ configured }) => {
      if (alive) setOnline(configured);
    }).catch(() => {
      if (alive) setOnline(false);
    });
    return () => {
      alive = false;
      attempt.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    if (image) preview.current?.getContext("2d").drawImage(image, 0, 0);
  }, [image]);

  function clearResult() {
    setLines([]);
    setActiveLine(null);
    setShowOriginal(false);
    setError("");
    setStatus("");
  }

  async function scan(photo) {
    const controller = new AbortController();
    attempt.current?.abort();
    attempt.current = controller;
    const { signal } = controller;
    let worker;
    clearResult();
    setBusy(true);
    setStatus("Reading the photo…");
    try {
      const canvas = await fileCanvas(photo, 2400).catch(() => {
        throw new Error("This photo could not be opened. Try a JPG or PNG.");
      });
      signal.throwIfAborted();
      setImage(canvas);
      worker = await createOcrWorker(from, signal, { includeEnglish: false });
      const found = detectedLines(await recognizeImage(worker, canvas, signal, true));
      if (!found.length) {
        setStatus("No text found. Try a closer, sharper photo.");
        return;
      }
      await rereadLatinLines(worker, canvas, found, from, signal);
      setStatus("Translating…");
      const groups = new Map();
      for (const line of found) {
        const language = latinOnlyLine(line.text, from) ? "en" : from;
        if (!groups.has(language)) groups.set(language, []);
        groups.get(language).push(line);
      }
      const translations = await Promise.all([...groups].map(async ([language, group]) => {
        const result = await translationsFor(language, to, online, group.map((line) => line.text), signal);
        return group.map((line, index) => [line, result[index]]);
      }));
      signal.throwIfAborted();
      const byLine = new Map(translations.flat());
      const measure = document.createElement("canvas").getContext("2d");
      measure.font = '600 100px "DM Sans", sans-serif';
      setLines(found.map((line) => {
        const translated = byLine.get(line)?.trim() ?? "";
        const unclear = !translated || latinOnlyLine(translated, to);
        const display = unclear ? unreadableTranslations[to] ?? "Untranslated" : translated;
        const width = Math.max(1, measure.measureText(display).width);
        return { ...line, display, unclear, fit: 9200 / width };
      }));
      setStatus("");
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure?.message || String(failure));
        setStatus("");
      }
    } finally {
      await worker?.terminate();
      if (attempt.current === controller) setBusy(false);
    }
  }

  function choosePhoto(event) {
    const photo = event.target.files?.[0];
    event.target.value = "";
    if (!photo) return;
    setImage(null);
    setFile(photo);
    void scan(photo);
  }

  function changeLanguage(setLanguage, value) {
    setLanguage(value);
    clearResult();
  }

  const selected = lines[activeLine];
  return <section className="photo-translate" aria-labelledby="translate-heading">
    <div className="section-heading">
      <div>
        <h2 id="translate-heading">Photo translation</h2>
        <p>Choose a photo of a menu, sign, or label.</p>
      </div>
    </div>
    <div className="translate-card">
      <div className="translate-controls">
        <label>Photo language
          <select value={from} disabled={busy} onChange={(event) => changeLanguage(setFrom, event.target.value)}>
            {photoLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
          </select>
        </label>
        <label>Translate to
          <select value={to} disabled={busy} onChange={(event) => changeLanguage(setTo, event.target.value)}>
            {photoLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
          </select>
        </label>
      </div>
      <div className="translate-upload">
        <label className="primary-btn trip-file-button">{file ? "Choose another photo" : "Choose photo"}
          <input type="file" accept="image/*" disabled={busy || online === null} onChange={choosePhoto} />
        </label>
        {file && <span className="translate-filename">{file.name}</span>}
        {file && !busy && !lines.length && <button type="button" className="outline-btn" onClick={() => void scan(file)}>
          Translate photo
        </button>}
      </div>
      {(status || error) && <p className="translate-status" role={error ? "alert" : "status"}>{error || status}</p>}
    </div>
    {image && <div className="translate-results">
      <div className="translate-original">
        <header className="translate-result-header">
          <h3>{lines.length && !showOriginal ? "Translated photo" : "Original photo"}</h3>
          {lines.length > 0 && <button type="button" className="outline-btn" onClick={() => setShowOriginal(!showOriginal)}>
            {showOriginal ? "Show translation" : "Show original"}
          </button>}
        </header>
        <div className="translate-image">
          <canvas ref={preview} width={image.width} height={image.height} role="img" aria-label="Original photo" />
          {!showOriginal && lines.map((line, index) => {
            const area = lineRegion(line.box, image.width, image.height);
            return <button key={index} type="button" className="translate-region" aria-label={line.display}
              style={{
                left: area.left + "%", top: area.top + "%", width: area.width + "%", height: area.height + "%",
                "--translation-fit": line.fit + "cqw",
              }} onClick={() => {
                setActiveLine(index);
                lineDialog.current.showModal();
              }}><span dir="auto">{line.display}</span></button>;
          })}
        </div>
        {lines.length > 0 && !showOriginal && <p className="translate-status">Tap a translation to read it at full size.</p>}
      </div>
    </div>}
    <dialog ref={lineDialog} className="stop-notes-dialog translate-line-dialog" aria-labelledby="translate-line-title">
      <header>
        <h3 id="translate-line-title">Translated line</h3>
        <button type="button" aria-label="Close translated line" onClick={() => lineDialog.current.close()}>×</button>
      </header>
      {selected && <>
        <strong dir="auto">{selected.display}</strong>
        <p dir="auto">{selected.text}</p>
        {selected.unclear && <p>Try a closer photo or check the photo language.</p>}
      </>}
    </dialog>
  </section>;
}
