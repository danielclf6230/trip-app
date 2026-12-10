import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { translateLines } from "./api";
import { canRecordBrowserSpeech, prepareSpeechAudio, recordBrowserSpeech, transcribeBrowserSpeech } from "./browserSpeech";
import { translationLanguages } from "./ocr";
import TranslateIcon from "./TranslateIcon";

const speechLocales = {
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
  "not-allowed": "Allow microphone access in your browser settings and try again.",
  "service-not-allowed": "This browser blocked speech recognition. Try keyboard dictation.",
  "audio-capture": "No microphone was found. You can type below.",
  "language-not-supported": "Your device couldn’t recognize this language. Try keyboard dictation or type below.",
  "no-speech": "No speech was heard. Try again or type below.",
  network: "The browser’s speech service couldn’t connect. Try again or use keyboard dictation.",
};
let nextSpeechSession = Date.now() * 1000;
const microphoneErrors = {
  NotAllowedError: "Microphone access was blocked. Allow it in this site’s browser settings and tap the microphone again.",
  NotFoundError: recognitionErrors["audio-capture"],
  NotReadableError: "Couldn’t access the microphone. Close other apps using it and try again.",
};
const localSpeechStatus = {
  permission: "Waiting for microphone access…",
  recording: "Recording… Tap stop when you’re done.",
  loading: "Loading the speech model… The first download may take a moment.",
  transcribing: "Recognizing speech on your device…",
};

export default function VoiceTranslate({ tripId, destinationLanguage, service }) {
  const [from, setFrom] = useState(destinationLanguage === "en" ? "zh-Hant" : "en");
  const [to, setTo] = useState(destinationLanguage);
  const [source, setSource] = useState("");
  const [result, setResult] = useState("");
  const [listening, setListening] = useState(false);
  const [nativeSpeech, setNativeSpeech] = useState(() => isTauri() ? null : false);
  const [localPhase, setLocalPhase] = useState("");
  const [translating, setTranslating] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const recognition = useRef(null);
  const sourceField = useRef(null);
  const pending = useRef(null);
  const speech = useRef(null);
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const useLocalSpeech = !isTauri() && canRecordBrowserSpeech();
  const keyboardOnly = nativeSpeech === false && !Recognition && !useLocalSpeech;
  const processingSpeech = localPhase === "loading" || localPhase === "transcribing";

  useEffect(() => {
    let active = true;
    if (isTauri()) {
      invoke("native_speech_available").then((available) => {
        if (active) setNativeSpeech(available);
      }).catch(() => {
        if (active) setNativeSpeech(false);
      });
    }
    return () => {
      active = false;
      const session = recognition.current;
      recognition.current = null;
      session?.abort();
      pending.current?.abort();
      pending.current = null;
      if (speech.current) {
        speech.current = null;
        globalThis.speechSynthesis?.cancel();
      }
    };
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

  async function listenLocally() {
    clearTranslation();
    const controller = new AbortController();
    const { signal } = controller;
    setListening(true);
    setLocalPhase("permission");
    const recording = recordBrowserSpeech(signal, () => setLocalPhase("recording"));
    let processing = false;
    const session = {
      stop: () => processing ? controller.abort() : recording.stop(),
      abort: () => controller.abort(),
    };
    recognition.current = session;
    try {
      const audio = await recording.audio;
      if (recognition.current !== session) return;
      processing = true;
      setLocalPhase("loading");
      const samples = await prepareSpeechAudio(audio);
      signal.throwIfAborted();
      if (!samples) throw new Error(recognitionErrors["no-speech"]);
      const transcript = await transcribeBrowserSpeech(samples, from.split("-")[0], signal, () => setLocalPhase("transcribing"));
      if (recognition.current !== session) return;
      const text = transcript.trim().slice(0, maxLength);
      if (!text) throw new Error(recognitionErrors["no-speech"]);
      setSource(text);
      void translate(text);
    } catch (failure) {
      if (recognition.current !== session || failure.name === "AbortError") return;
      setError(microphoneErrors[failure.name] ?? failure.message ?? "Couldn’t recognize speech. Try again.");
    } finally {
      if (recognition.current === session) {
        recognition.current = null;
        setListening(false);
        setLocalPhase("");
      }
    }
  }

  function toggleListening() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    if (useLocalSpeech) {
      void listenLocally();
      return;
    }
    setError("");
    if (nativeSpeech) {
      clearTranslation();
      const id = ++nextSpeechSession;
      const finish = (cancel) => invoke("finish_native_speech", { id, cancel }).catch(() => {});
      const session = { stop: () => finish(false), abort: () => finish(true) };
      recognition.current = session;
      setListening(true);
      invoke("recognize_native_speech", { id, locale: speechLocales[from] }).then((transcript) => {
        if (recognition.current !== session) return;
        const text = transcript.trim().slice(0, maxLength);
        if (text) {
          setSource(text);
          void translate(text);
        }
      }).catch((failure) => {
        if (recognition.current === session) setError(failure?.message || String(failure));
      }).finally(() => {
        if (recognition.current !== session) return;
        recognition.current = null;
        setListening(false);
      });
      return;
    }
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
        setError(recognitionErrors[code] ?? "Speech recognition failed. Try again or type below.");
      };
      session.onend = () => {
        if (recognition.current !== session) return;
        recognition.current = null;
        setListening(false);
        if (!completed && lastHeard) void translate(lastHeard);
        if (!lastHeard) setError(recognitionErrors["no-speech"]);
      };
      session.start();
      clearTranslation();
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
    const primary = locale.split("-")[0].toLowerCase();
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
  const microphoneLabel = processingSpeech ? "Cancel speech recognition" : listening ? "Stop listening" : "Start speaking";
  const playbackLabel = playing ? "Playing translation" : "Play translation";
  return <section className="translate-card voice-translate" aria-labelledby="voice-heading">
    <h3 id="voice-heading">Voice translation</h3>
    <div className="translate-controls voice-languages">
      <label>Speak in
        <select value={from} disabled={listening} onChange={(event) => {
          setFrom(event.target.value);
          setSource("");
          clearTranslation();
        }}>
          {translationLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
      <button type="button" className="outline-btn voice-swap" aria-label="Swap languages" title="Swap languages"
        disabled={listening || from === to} onClick={() => {
          setFrom(to);
          setTo(from);
          setSource("");
          clearTranslation();
        }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
          strokeLinejoin="round" aria-hidden="true"><path d="M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4" /></svg>
      </button>
      <label>Translate speech to
        <select value={to} disabled={listening} onChange={(event) => {
          setTo(event.target.value);
          clearTranslation();
        }}>
          {translationLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
    </div>
    <div className="voice-actions">
      {!keyboardOnly && <button type="button" className="primary-btn translate-icon-button"
        aria-label={microphoneLabel} title={microphoneLabel}
        disabled={nativeSpeech === null} onClick={toggleListening}>
        <TranslateIcon name={listening ? "stop" : "microphone"} />
      </button>}
      <button type="button" className="outline-btn translate-icon-button" aria-label="Use keyboard dictation"
        title="Use keyboard dictation" disabled={listening} onClick={() => sourceField.current?.focus()}>
        <TranslateIcon name="keyboard" />
      </button>
      <span className="translate-status" role="status">
        {localSpeechStatus[localPhase] || (listening ? "Listening…" : translating ? "Translating…" : keyboardOnly
          ? "Use your keyboard’s microphone to dictate into Original." : useLocalSpeech && !error && !result
            ? "Tap the microphone to record and recognize speech on your device." : "")}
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
      <button type="button" className="primary-btn translate-icon-button" aria-label={playbackLabel}
        title={playbackLabel} disabled={playing || listening} onClick={playResult}>
        <TranslateIcon name="speaker" />
      </button>
    </div> : source.trim() && !listening && !translating && <div className="voice-actions">
      <button type="button" className="outline-btn translate-icon-button" disabled={!ready && from !== to}
        aria-label="Translate text" title="Translate text" onClick={() => void translate(source)}>
        <TranslateIcon name="translate" />
      </button>
    </div>}
    {service && !ready && <p className="translate-status">Online voice translation is unavailable.</p>}
    {error && <p className="translate-status" role="alert">{error}</p>}
  </section>;
}
