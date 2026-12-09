import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { translateLines, translationStatus } from "./api";
import { createOcrWorker, defaultOcrLanguage, fileCanvas, ocrLanguages, recognizeImage } from "./ocr";
import { lineRegion } from "./translationFrame";

const targets = [{ code: "yue", label: "Cantonese" }, ...ocrLanguages];

function detectedLines(data) {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  ).filter((line) => /\p{L}/u.test(line.text) && line.confidence >= 40)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)
    .slice(0, 25)
    .map((line) => ({ text: line.text.trim().slice(0, 300), box: line.bbox }));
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
  const [to, setTo] = useState(() => defaultOcrLanguage(trip) === "en" ? "yue" : "en");
  const [online, setOnline] = useState(null);
  const [file, setFile] = useState(null);
  const [image, setImage] = useState(null);
  const [lines, setLines] = useState([]);
  const [activeLine, setActiveLine] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const preview = useRef(null);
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
      const canvas = await fileCanvas(photo, 1800).catch(() => {
        throw new Error("This photo could not be opened. Try a JPG or PNG.");
      });
      signal.throwIfAborted();
      setImage(canvas);
      worker = await createOcrWorker(from, signal);
      const found = detectedLines(await recognizeImage(worker, canvas, signal, true));
      if (!found.length) {
        setStatus("No text found. Try a closer, sharper photo.");
        return;
      }
      setStatus("Translating…");
      const translated = await translationsFor(from, to, online, found.map((line) => line.text), signal);
      signal.throwIfAborted();
      setLines(found.map((line, index) => ({ ...line, translated: translated[index] })));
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
  const region = selected && lineRegion(selected.box, image.width, image.height);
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
            {ocrLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
          </select>
        </label>
        <label>Translate to
          <select value={to} disabled={busy} onChange={(event) => changeLanguage(setTo, event.target.value)}>
            {targets.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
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
    {(image || lines.length > 0) && <div className="translate-results">
      {image && <div className="translate-original">
        <h3>Original photo</h3>
        <div className="translate-image">
          <canvas ref={preview} width={image.width} height={image.height} role="img" aria-label="Original photo" />
          {region && <span className="translate-region" aria-hidden="true" style={{
            left: region.left + "%", top: region.top + "%", width: region.width + "%", height: region.height + "%",
          }} />}
        </div>
      </div>}
      {lines.length > 0 && <section className="translation-transcript" aria-label="Translated text">
        <h3>Translated text</h3>
        <ol>{lines.map((line, index) => <li key={index}>
          <button type="button" aria-pressed={index === activeLine} onClick={() => setActiveLine(index === activeLine ? null : index)}>
            <strong dir="auto">{line.translated}</strong><span dir="auto">{line.text}</span>
          </button>
        </li>)}</ol>
      </section>}
    </div>}
  </section>;
}
