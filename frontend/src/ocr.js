import workerUrl from "tesseract.js/dist/worker.min.js?url";
import coreUrl from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";

export const ocrLanguages = [
  { code: "ja", ocr: "jpn", label: "Japanese" },
  { code: "en", ocr: "eng", label: "English" },
  { code: "zh-Hant", ocr: "chi_tra", label: "Traditional Chinese" },
  { code: "zh-Hans", ocr: "chi_sim", label: "Simplified Chinese" },
  { code: "ko", ocr: "kor", label: "Korean" },
  { code: "fr", ocr: "fra", label: "French" },
  { code: "es", ocr: "spa", label: "Spanish" },
  { code: "it", ocr: "ita", label: "Italian" },
  { code: "de", ocr: "deu", label: "German" },
  { code: "pt", ocr: "por", label: "Portuguese" },
  { code: "vi", ocr: "vie", label: "Vietnamese" },
  { code: "th", ocr: "tha", label: "Thai" },
  { code: "id", ocr: "ind", label: "Indonesian" },
  { code: "ar", ocr: "ara", label: "Arabic" },
];

export const translationLanguages = ocrLanguages.map(({ code, label }) => ({
  code,
  label: code === "zh-Hant" ? "Chinese (繁體)" : label,
}));

export function defaultOcrLanguage(trip) {
  const destination = (trip.country + " " + trip.city).toLowerCase();
  if (/japan|tokyo|osaka|kyoto|日本|東京/.test(destination)) return "ja";
  if (/hong kong|taiwan|macau|香港|台灣|臺灣|澳門/.test(destination)) return "zh-Hant";
  if (/china|beijing|shanghai|中國|中国/.test(destination)) return "zh-Hans";
  if (/korea|seoul|韓國|韩国/.test(destination)) return "ko";
  if (/thailand|bangkok/.test(destination)) return "th";
  return "en";
}

export async function createOcrWorker(language, signal, { includeEnglish = true } = {}) {
  const { createWorker, PSM } = await import("tesseract.js");
  signal?.throwIfAborted();
  const model = ocrLanguages.find((entry) => entry.code === language)?.ocr ?? "eng";
  const models = includeEnglish && model !== "eng" ? [model, "eng"] : model;
  const worker = await createWorker(models, 1, {
    workerPath: new URL(workerUrl, location.href).href,
    corePath: new URL(coreUrl, location.href).href,
    workerBlobURL: false,
  });
  if (signal?.aborted) {
    await worker.terminate();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", () => { void worker.terminate(); }, { once: true });
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  return worker;
}

export async function recognizeImage(worker, source, signal, blocks = false) {
  signal?.throwIfAborted();
  const scan = worker.recognize(source, {}, { blocks });
  if (!signal) return (await scan).data;
  let onAbort;
  const aborted = new Promise((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return (await Promise.race([scan, aborted])).data;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function imageCanvas(source, maxEdge = 1600) {
  const width = source.videoWidth ?? source.naturalWidth ?? source.width;
  const height = source.videoHeight ?? source.naturalHeight ?? source.height;
  if (!width || !height) throw new Error("This image or camera frame could not be read.");
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function fileCanvas(file, maxEdge) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return imageCanvas(image, maxEdge);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function scanReceipt(file, language, signal) {
  let worker;
  async function scan(canvas) {
    worker ??= await createOcrWorker(language, signal);
    signal.throwIfAborted();
    return (await recognizeImage(worker, canvas, signal)).text;
  }
  try {
    if (file.type !== "application/pdf") return await scan(await fileCanvas(file, 2000));
    const [{ getDocument, GlobalWorkerOptions, version }, { default: pdfWorker }] = await Promise.all([
      import("pdfjs-dist/build/pdf.mjs"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]);
    GlobalWorkerOptions.workerSrc = new URL(pdfWorker, location.href).href;
    const assets = "https://cdn.jsdelivr.net/npm/pdfjs-dist@" + version + "/";
    const documentTask = getDocument({
      data: await file.arrayBuffer(),
      isEvalSupported: false,
      cMapUrl: assets + "cmaps/",
      standardFontDataUrl: assets + "standard_fonts/",
      wasmUrl: assets + "wasm/",
    });
    try {
      const pdf = await documentTask.promise;
      const parts = [];
      for (let index = 1; index <= Math.min(3, pdf.numPages); index += 1) {
        signal.throwIfAborted();
        const page = await pdf.getPage(index);
        const lines = (await page.getTextContent()).items.map((item) =>
          "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
        ).join("");
        if (lines.trim().length > 15) {
          parts.push(lines);
        } else {
          const viewport = page.getViewport({ scale: Math.min(2, 1900 / page.getViewport({ scale: 1 }).height) });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, viewport }).promise;
          parts.push(await scan(canvas));
        }
      }
      return parts.join("\n");
    } finally {
      await documentTask.destroy();
    }
  } finally {
    await worker?.terminate();
  }
}
