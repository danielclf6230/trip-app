import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { scanTranslationPhoto, translateLines, translationStatus } from "./api";
import { createOcrWorker, defaultOcrLanguage, fileCanvas, imageCanvas, recognizeImage, translationLanguages } from "./ocr";
import { cleanChineseTranslation, latinOnlyLine, lineRegion, normalizeOcrText, withoutPrice } from "./translationFrame";
import VoiceTranslate from "./VoiceTranslate";
import TranslateIcon from "./TranslateIcon";
import TripSectionTitle from "./TripSectionTitle";
import { useCamera } from "./useCamera";

const unreadableTranslations = {
  "zh-Hant": "未能翻譯",
  "zh-Hans": "未能翻译",
  ja: "翻訳できません",
  ko: "번역할 수 없음",
};

function detectedLines(data) {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  ).filter((line) => /\p{L}/u.test(line.text) && line.confidence >= 25)
    .map((line) => ({ text: line.text.trim(), box: line.bbox, confidence: line.confidence, words: line.words }));
}

function sameTextRegion(a, b) {
  const sharedWidth = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const sharedHeight = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return sharedWidth > Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.5 &&
    sharedHeight > Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.5;
}

async function readPhotoLines(worker, image, language, signal) {
  const first = detectedLines(await recognizeImage(worker, image, signal, true));
  if (language !== "ja") return first;
  const { PSM } = await import("tesseract.js");
  signal.throwIfAborted();
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const extra = detectedLines(await recognizeImage(worker, image, signal, true));
  for (const line of extra) {
    if (line.confidence >= 55 && !first.some((existing) => sameTextRegion(existing.box, line.box))) first.push(line);
  }
  return first;
}

function photoForGoogle(canvas) {
  for (const quality of [0.9, 0.75, 0.55]) {
    const encoded = canvas.toDataURL("image/jpeg", quality).split(",")[1];
    if (encoded.length <= 2000000) return encoded;
  }
  throw new Error("This photo is too large to scan. Crop it and try again.");
}

async function rereadUnclearLines(worker, image, lines, language, signal) {
  const candidates = lines.filter((line) => latinOnlyLine(line.text, language) ||
    language === "ja" && (line.confidence < 60 || /[a-z]{2}/i.test(line.text))).slice(0, 12);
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
    const text = normalizeOcrText(result.text, language);
    const originalLatin = (line.text.match(/[a-z]/gi) ?? []).length;
    const retryLatin = (text.match(/[a-z]/gi) ?? []).length;
    if (result.confidence >= Math.max(42, line.confidence - 8) && /\p{L}/u.test(text) &&
        !latinOnlyLine(text, language) && (retryLatin < originalLatin || result.confidence > line.confidence + 8)) {
      line.text = text.replace(/(?:[¥￥$€£₩]\s*)?\d[\d.,\s]*(?:円|元|圓)?$/u, "").trim() || line.text;
    }
  }
}

async function translationsFor(tripId, from, to, online, lines, signal) {
  if (from === to) return lines;
  if (online) return (await translateLines(tripId, from, to, lines, signal)).lines;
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

export default function PhotoTranslate({ trip, tripId }) {
  const [from, setFrom] = useState(() => defaultOcrLanguage(trip));
  const [to, setTo] = useState(() => defaultOcrLanguage(trip) === "zh-Hant" ? "en" : "zh-Hant");
  const [service, setService] = useState(null);
  const [file, setFile] = useState(null);
  const [image, setImage] = useState(null);
  const [lines, setLines] = useState([]);
  const [activeLine, setActiveLine] = useState(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const preview = useRef(null);
  const photoDialog = useRef(null);
  const lineDialog = useRef(null);
  const attempt = useRef(null);
  const { video, camera, cameraError, start: startCamera, stop: stopCamera } = useCamera();
  const cameraOpen = camera !== "off";

  useEffect(() => {
    let alive = true;
    translationStatus(tripId).then((availability) => {
      if (alive) setService(availability);
    }).catch((failure) => {
      if (!alive) return;
      if (failure.status === 403) setError(failure.message);
      else setService({ configured: false, cloudOcr: false });
    });
    return () => {
      alive = false;
      attempt.current?.abort();
    };
  }, [tripId]);

  useLayoutEffect(() => {
    if (!image || !lines.length) return;
    preview.current.getContext("2d").drawImage(image, 0, 0);
    if (!photoDialog.current.open) photoDialog.current.showModal();
  }, [image, lines]);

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
      let recognized;
      if (service.cloudOcr) {
        ({ lines: recognized } = await scanTranslationPhoto(tripId, from, photoForGoogle(canvas), signal));
      } else {
        worker = await createOcrWorker(from, signal, { includeEnglish: false });
        recognized = await readPhotoLines(worker, canvas, from, signal);
      }
      const found = recognized
        .map((line) => withoutPrice(line, from))
        .filter((line) => line.box && /\p{L}/u.test(line.text))
        .sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0)
        .slice(0, 100);
      if (!found.length) {
        setStatus("No text found. Try a closer, sharper photo.");
        return;
      }
      if (worker) await rereadUnclearLines(worker, canvas, found, from, signal);
      setStatus("Translating…");
      const groups = new Map();
      for (const line of found) {
        const language = latinOnlyLine(line.text, from) ? "en" : from;
        if (!groups.has(language)) groups.set(language, []);
        groups.get(language).push(line);
      }
      const translations = await Promise.all([...groups].map(async ([language, group]) => {
        const entries = [];
        for (let first = 0; first < group.length; first += 25) {
          const batch = group.slice(first, first + 25);
          const result = await translationsFor(tripId, language, to, service.configured, batch.map((line) => line.text.slice(0, 300)), signal);
          entries.push(...batch.map((line, index) => [line, result[index]]));
        }
        return entries;
      }));
      signal.throwIfAborted();
      const byLine = new Map(translations.flat());
      const measure = document.createElement("canvas").getContext("2d");
      measure.font = '600 100px "DM Sans", sans-serif';
      setLines(found.map((line) => {
        const translated = byLine.get(line)?.trim() ?? "";
        const chinese = to.startsWith("zh-");
        const unclear = !translated || (chinese ? !/\p{Script=Han}/u.test(translated) : latinOnlyLine(translated, to));
        const display = unclear ? unreadableTranslations[to] ?? "Untranslated"
          : chinese ? cleanChineseTranslation(translated) : translated;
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
    scanSelectedPhoto(photo);
  }

  function scanSelectedPhoto(photo) {
    stopCamera();
    setImage(null);
    setFile(photo);
    void scan(photo);
  }

  function takePhoto() {
    try {
      const canvas = imageCanvas(video.current, 2400);
      const capture = new AbortController();
      attempt.current?.abort();
      attempt.current = capture;
      setBusy(true);
      stopCamera();
      canvas.toBlob((blob) => {
        if (capture.signal.aborted) return;
        if (blob) {
          scanSelectedPhoto(new File([blob], "camera-photo.jpg", { type: "image/jpeg" }));
        } else {
          setBusy(false);
          setError("Couldn’t take a photo. Open the camera and try again.");
        }
      }, "image/jpeg", 0.92);
    } catch (failure) {
      setBusy(false);
      setError(failure.message);
    }
  }

  function changeLanguage(setLanguage, value) {
    setLanguage(value);
    clearResult();
  }

  const selected = lines[activeLine];
  const cameraLabel = cameraOpen ? "Close camera" : "Open camera";
  return <section className="trip-translate" aria-labelledby="translate-heading">
    <TripSectionTitle tab="translate" id="translate-heading" title="Translate"
      text="Translate a conversation or read text in a photo." />
    <VoiceTranslate key={tripId} tripId={tripId} destinationLanguage={defaultOcrLanguage(trip)} service={service} />
    <section className="translate-card photo-translate" aria-labelledby="photo-heading">
      <h3 id="photo-heading">Photo translation</h3>
      <div className="translate-controls">
        <label>Photo language
          <select value={from} disabled={busy} onChange={(event) => changeLanguage(setFrom, event.target.value)}>
            {translationLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
          </select>
        </label>
        <label>Translate to
          <select value={to} disabled={busy} onChange={(event) => changeLanguage(setTo, event.target.value)}>
            {translationLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
          </select>
        </label>
      </div>
      <div className="translate-upload">
        <button type="button" className="outline-btn translate-icon-button" aria-label={cameraLabel} title={cameraLabel}
          aria-expanded={cameraOpen} aria-controls="translate-camera" disabled={busy}
          onClick={() => cameraOpen ? stopCamera() : void startCamera()}>
          <TranslateIcon name={cameraOpen ? "stop" : "camera"} />
        </button>
        <label className="primary-btn trip-file-button translate-icon-button">
          <TranslateIcon name="photo" />
          <input type="file" accept="image/*" aria-label={file ? "Choose another photo" : "Choose photo"}
            title={file ? "Choose another photo" : "Choose photo"}
            disabled={busy || service === null} onChange={choosePhoto} />
        </label>
        {file && <span className="translate-filename">{file.name}</span>}
        {file && !busy && !lines.length && <button type="button" className="outline-btn" onClick={() => void scan(file)}>
          Translate photo
        </button>}
        {lines.length > 0 && <button type="button" className="outline-btn" onClick={() => photoDialog.current.showModal()}>
          View translated photo
        </button>}
      </div>
      <div id="translate-camera" className="translate-camera" hidden={!cameraOpen}>
        <video ref={video} muted playsInline aria-label="Photo translation camera preview" />
        {camera === "starting"
          ? <p className="translate-status" role="status">Waiting for camera access…</p>
          : <button type="button" className="primary-btn" disabled={busy || service === null} onClick={takePhoto}>Take photo</button>}
      </div>
      {cameraError && !cameraOpen && <p className="translate-status" role="alert">{cameraError}</p>}
      {service?.cloudOcr && <p className="translate-status">Photos are sent to Google to read and translate the text.</p>}
      {(status || error) && <p className="translate-status" role={error ? "alert" : "status"}>{error || status}</p>}
    </section>
    {image && lines.length > 0 && <dialog ref={photoDialog} className="translate-photo-dialog" aria-labelledby="translate-photo-title"
      onClick={(event) => { if (event.target === event.currentTarget) photoDialog.current.close(); }}>
      <header>
        <h3 id="translate-photo-title">{showOriginal ? "Original photo" : "Translated photo"}</h3>
        <button type="button" className="translate-photo-close" aria-label="Close photo" onClick={() => photoDialog.current.close()}>×</button>
      </header>
      <div className="translate-photo-body">
        <div className="translate-result-header">
          <button type="button" className="outline-btn" onClick={() => setShowOriginal(!showOriginal)}>
            {showOriginal ? "Show translation" : "Show original"}
          </button>
          {!showOriginal && <p className="translate-status">Tap a translation to read it at full size.</p>}
        </div>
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
      </div>
    </dialog>}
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
