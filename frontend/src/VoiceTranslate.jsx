import { useEffect, useRef, useState } from "react";
import { translateLines } from "./api";
import { translationLanguages } from "./ocr";

const voiceLanguages = [
  { code: "yue", label: "Cantonese" },
  ...translationLanguages,
];
const speechLocales = {
  yue: "zh-HK",
  en: "en-US",
  ja: "ja-JP",
  "zh-Hant": "zh-TW",
  "zh-Hans": "zh-CN",
  ko: "ko-KR",
  fr: "fr-FR",
  es: "es-ES",
  it: "it-IT",
  de: "de-DE",
  pt: "pt-PT",
  vi: "vi-VN",
  th: "th-TH",
  id: "id-ID",
  ar: "ar-SA",
};
const maxLength = 300;
const recognitionErrors = {
  "not-allowed": "Allow microphone access to speak, or type below.",
  "audio-capture": "No microphone was found. You can type below.",
  "language-not-supported": "Your device couldn’t recognize this language. Try keyboard dictation or type below.",
  "no-speech": "No speech was heard. Try again or type below.",
};

export default function VoiceTranslate({ tripId, destinationLanguage, service }) {
  const [from, setFrom] = useState("yue");
  const [to, setTo] = useState(destinationLanguage);
  const [source, setSource] = useState("");
  const [result, setResult] = useState("");
  const [listening, setListening] = useState(false);
  const [recognitionBlocked, setRecognitionBlocked] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const recognition = useRef(null);
  const returningToCantonese = useRef(false);
  const sourceField = useRef(null);
  const pending = useRef(null);
  const speech = useRef(null);
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const useKeyboard = !Recognition || recognitionBlocked;

  useEffect(() => () => {
    const session = recognition.current;
    recognition.current = null;
    session?.abort();
    pending.current?.abort();
    if (speech.current) {
      speech.current = null;
      globalThis.speechSynthesis?.cancel();
    }
  }, []);

  function clearTranslation() {
    pending.current?.abort();
    pending.current = null;
    if (speech.current) {
      speech.current = null;
      globalThis.speechSynthesis.cancel();
    }
    setPlaying(false);
    setTranslating(false);
    setResult("");
    setError("");
  }

  async function translate(text) {
    const sentence = text.trim().slice(0, maxLength);
    if (!sentence) return;
    clearTranslation();
    if (from === to) {
      setResult(sentence);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setTranslating(true);
    try {
      const { lines } = await translateLines(tripId, from, to, [sentence], controller.signal);
      if (pending.current === controller) setResult(lines[0]);
    } catch (failure) {
      if (pending.current === controller) setError(failure.message || "Couldn’t translate. Try again.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setTranslating(false);
      }
    }
  }

  function toggleListening() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    clearTranslation();
    setSource("");
    try {
      const session = new Recognition();
      recognition.current = session;
      session.lang = speechLocales[from];
      session.interimResults = true;
      session.continuous = false;
      let completed = false;
      let lastHeard = "";
      session.onresult = ({ results }) => {
        if (recognition.current !== session || completed) return;
        const entries = Array.from(results);
        const text = entries.map((entry) => entry[0].transcript.trim()).join(" ").slice(0, maxLength);
        lastHeard = text;
        setSource(text);
        if (text && entries.every((entry) => entry.isFinal)) {
          completed = true;
          void translate(text);
        }
      };
      session.onerror = ({ error: code }) => {
        if (recognition.current !== session) return;
        recognition.current = null;
        setListening(false);
        if (code === "service-not-allowed") {
          setRecognitionBlocked(true);
          return;
        }
        setError(recognitionErrors[code] ?? "Speech recognition failed. Try again or type below.");
      };
      session.onend = () => {
        if (recognition.current !== session) return;
        recognition.current = null;
        setListening(false);
        if (!completed && lastHeard) void translate(lastHeard);
      };
      session.start();
      setListening(true);
    } catch {
      recognition.current = null;
      setListening(false);
      setError("Couldn’t start the microphone. Check permissions or type below.");
    }
  }

  function playResult() {
    const synth = globalThis.speechSynthesis;
    if (!synth || !globalThis.SpeechSynthesisUtterance) {
      setError("Audio playback is unavailable in this browser.");
      return;
    }
    const locale = speechLocales[to];
    const normalize = (language) => language.toLowerCase().replaceAll("_", "-");
    const voices = synth.getVoices();
    const primary = to === "yue" ? "yue" : locale.split("-")[0].toLowerCase();
    const voice = voices.find((item) => normalize(item.lang) === normalize(locale)) ??
      voices.find((item) => primary !== "zh" && normalize(item.lang).split("-")[0] === primary);
    if (voices.length && !voice) {
      setError("This device doesn’t have a voice for the selected language.");
      return;
    }
    if (speech.current) synth.cancel();
    const utterance = new SpeechSynthesisUtterance(result);
    utterance.lang = locale;
    if (voice) utterance.voice = voice;
    speech.current = utterance;
    setPlaying(true);
    setError("");
    utterance.onend = () => {
      if (speech.current !== utterance) return;
      speech.current = null;
      setPlaying(false);
    };
    utterance.onerror = () => {
      if (speech.current !== utterance) return;
      speech.current = null;
      setPlaying(false);
      setError("Couldn’t play the translation. Check your device’s speech settings.");
    };
    synth.speak(utterance);
  }

  const ready = Boolean(service?.configured);
  return <section className="translate-card voice-translate" aria-labelledby="voice-heading">
    <h3 id="voice-heading">Voice translation</h3>
    <div className="translate-controls voice-languages">
      <label>Speak in
        <select value={from} disabled={listening} onChange={(event) => {
          returningToCantonese.current = false;
          setFrom(event.target.value);
          setSource("");
          clearTranslation();
        }}>
          {voiceLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
      <button type="button" className="outline-btn voice-swap" aria-label="Swap languages" title="Swap languages"
        disabled={listening || (from === to && !returningToCantonese.current)} onClick={() => {
          setFrom(returningToCantonese.current ? "yue" : to);
          setTo(from === "yue" ? "zh-Hant" : from);
          returningToCantonese.current = from === "yue";
          setSource("");
          clearTranslation();
        }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
          strokeLinejoin="round" aria-hidden="true"><path d="M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4" /></svg>
      </button>
      <label>Translate speech to
        <select value={to} disabled={listening} onChange={(event) => {
          returningToCantonese.current = false;
          setTo(event.target.value);
          clearTranslation();
        }}>
          {translationLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
    </div>
    <div className="voice-actions">
      {useKeyboard ? <button type="button" className="outline-btn" onClick={() => sourceField.current?.focus()}>
        Use keyboard dictation
      </button> : <button type="button" className="primary-btn" disabled={!ready} onClick={toggleListening}>
        {listening ? "Stop listening" : "Start speaking"}
      </button>}
      <span className="translate-status" role="status">
        {translating ? "Translating…" : listening ? "Listening…" : useKeyboard
          ? "In-page speech is unavailable. Tap your keyboard’s microphone, then tap Translate text." : ""}
      </span>
    </div>
    <div className="voice-fields">
      <label>Original
        <textarea ref={sourceField} value={source} lang={speechLocales[from]} dir="auto" rows={2} maxLength={maxLength} readOnly={listening}
          onChange={(event) => { setSource(event.target.value); clearTranslation(); }} />
      </label>
      <div className="voice-output">
        <span>Translation</span>
        <div className="voice-result" lang={speechLocales[to]} dir="auto" aria-live="polite">{result}</div>
      </div>
    </div>
    {result ? <div className="voice-actions">
      <button type="button" className="primary-btn" disabled={playing || listening} onClick={playResult}>
        {playing ? "Playing…" : "Play translation"}
      </button>
    </div> : source.trim() && !listening && !translating && <div className="voice-actions">
      <button type="button" className="outline-btn" disabled={!ready}
        onClick={() => void translate(source)}>Translate text</button>
    </div>}
    {service && !ready && <p className="translate-status">Online voice translation is unavailable.</p>}
    {error && <p className="translate-status" role="alert">{error}</p>}
  </section>;
}
