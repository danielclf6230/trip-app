import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { canStreamBrowserSpeech, createBrowserSpeechWorker, streamBrowserSpeech } from "./browserSpeech";
import { translationLanguages } from "./ocr";
import { createStableSpeech } from "./stableSpeech";
import TranslateIcon from "./TranslateIcon";
import { useVoiceTranslation } from "./useVoiceTranslation";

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
const voiceLanguages = [{ code: "yue", label: "Cantonese (廣東話)" }, ...translationLanguages];
const spokenLabels = {
  "zh-Hant": "Mandarin (繁體)",
  "zh-Hans": "Mandarin (简体)",
};
const maxLength = 300;
const recognitionErrors = {
  "not-allowed": "Allow microphone access in your browser settings and try again.",
  "service-not-allowed": "This browser blocked speech recognition. Check this site’s microphone settings.",
  "audio-capture": "No microphone was found. You can type below.",
  "language-not-supported": "Your device couldn’t recognize this language.",
  "no-speech": "No speech was heard. Try again or type below.",
  network: "The browser’s speech service couldn’t connect. Try again.",
};
let nextSpeechSession = Date.now() * 1000;
const microphoneErrors = {
  NotAllowedError: "Microphone access was blocked. Allow it in this site’s browser settings and tap the microphone again.",
  NotFoundError: recognitionErrors["audio-capture"],
  NotReadableError: "Couldn’t access the microphone. Close other apps using it and try again.",
};
const localSpeechStatus = {
  permission: "Waiting for microphone access…",
  loading: "Loading speech recognition… Wait for Listening before speaking.",
  live: "Listening… Tap stop to translate.",
  finishing: "Finishing the transcript…",
};
const modelLoadingStatus = {
  yue: "Loading Cantonese recognition… The first download is about 240 MB.",
  ja: "Loading Japanese recognition… The first download is about 170 MB.",
};

export default function VoiceTranslate({ tripId, destinationLanguage, service }) {
  const [from, setFrom] = useState("yue");
  const [to, setTo] = useState(destinationLanguage === "zh-Hant" ? "en" : destinationLanguage);
  const [source, setSource] = useState("");
  const [listening, setListening] = useState(false);
  const [nativeSpeech, setNativeSpeech] = useState(() => isTauri() ? null : false);
  const [localPhase, setLocalPhase] = useState("");
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const recognition = useRef(null);
  const browserWorker = useRef(null);
  const sourceField = useRef(null);
  const speech = useRef(null);
  const ready = Boolean(service?.configured);
  const { result, translating, translationError } = useVoiceTranslation({ tripId, from, to, source, listening, ready });
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const useBrowserStreaming = !isTauri() && canStreamBrowserSpeech();
  const microphoneAvailable = nativeSpeech !== false || Boolean(Recognition) || useBrowserStreaming;

  useEffect(() => {
    const field = sourceField.current;
    if (listening && source) field.scrollTop = field.scrollHeight;
  }, [listening, source]);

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
      browserWorker.current?.worker.terminate();
      browserWorker.current = null;
      if (speech.current) {
        speech.current = null;
        globalThis.speechSynthesis?.cancel();
      }
    };
  }, []);

  function resetPlayback() {
    if (speech.current) {
      speech.current = null;
      globalThis.speechSynthesis.cancel();
    }
    setPlaying(false);
    setError("");
  }

  function resetInput() {
    resetPlayback();
    setSource("");
  }

  function listenInBrowser() {
    resetInput();
    const stableSpeech = createStableSpeech(speechLocales[from], maxLength);
    let heardSpeech = false;
    let session;
    function end() {
      if (recognition.current !== session) return;
      recognition.current = null;
      setListening(false);
      setLocalPhase("");
    }
    try {
      const kind = from === "yue" ? "cantonese" : from.startsWith("zh-") ? "mandarin" : from === "ja" ? "japanese" : "multilingual";
      if (browserWorker.current?.kind !== kind) {
        browserWorker.current?.worker.terminate();
        browserWorker.current = null;
        browserWorker.current = { kind, worker: createBrowserSpeechWorker(kind) };
      }
      session = streamBrowserSpeech(browserWorker.current.worker, from, {
        onPhase: setLocalPhase,
        onText(text, final) {
          if (recognition.current !== session) return;
          const transcript = stableSpeech(text, final);
          heardSpeech = true;
          setSource(transcript);
          if (transcript.length === maxLength) session.stop();
        },
        onDone(hadRecording) {
          if (hadRecording && !heardSpeech) setError(recognitionErrors["no-speech"]);
          end();
        },
        onError(error) {
          setError(microphoneErrors[error.name] ?? error.message);
          if (error.name !== "NotAllowedError" && error.name !== "NotFoundError") {
            browserWorker.current?.worker.terminate();
            browserWorker.current = null;
          }
          end();
        },
      });
      recognition.current = session;
      setListening(true);
    } catch (error) {
      setLocalPhase("");
      setError(error.message || "Couldn’t start the microphone. Try again.");
    }
  }

  function toggleListening() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    if (useBrowserStreaming) {
      listenInBrowser();
      return;
    }
    resetInput();
    if (nativeSpeech) {
      const id = ++nextSpeechSession;
      const finish = (cancel) => invoke("finish_native_speech", { id, cancel }).catch(() => {});
      let stopped = false;
      let finished = false;
      const session = {
        stop() {
          if (stopped) return;
          stopped = true;
          if (finished) end();
          else {
            setLocalPhase("finishing");
            void finish(false);
          }
        },
        abort: () => finish(true),
      };
      function end() {
        if (recognition.current !== session) return;
        recognition.current = null;
        setListening(false);
        setLocalPhase("");
      }
      recognition.current = session;
      setListening(true);
      invoke("recognize_native_speech", { id, locale: speechLocales[from] }).then((transcript) => {
        if (recognition.current !== session) return;
        const text = transcript.trim().slice(0, maxLength);
        if (text) setSource(text);
        finished = true;
        if (stopped) end();
      }).catch((failure) => {
        if (recognition.current !== session) return;
        setError(failure?.message || String(failure));
        end();
      });
      return;
    }
    try {
      const session = new Recognition();
      recognition.current = session;
      session.lang = speechLocales[from];
      session.interimResults = true;
      session.continuous = false;
      const stableSpeech = createStableSpeech(speechLocales[from], maxLength);
      let lastHeard = "";
      session.onresult = ({ results }) => {
        if (recognition.current !== session) return;
        const entries = Array.from(results);
        const text = entries.map((entry) => entry[0].transcript.trim()).join(" ").slice(0, maxLength);
        lastHeard = text;
        setSource(entries.every((entry) => entry.isFinal) ? text : stableSpeech(text, false));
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
        if (lastHeard) setSource(lastHeard);
        else setError(recognitionErrors["no-speech"]);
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

  const microphoneLabel = localPhase === "loading" ? "Cancel speech recognition" : listening ? "Stop listening" : "Start speaking";
  const playbackLabel = playing ? "Playing translation" : "Play translation";
  return <section className="translate-card voice-translate" aria-labelledby="voice-heading">
    <h3 id="voice-heading">Voice translation</h3>
    <div className="translate-controls voice-languages">
      <label>Speak in
        <select value={from} disabled={listening} onChange={(event) => {
          setFrom(event.target.value);
          resetInput();
        }}>
          {voiceLanguages.map(({ code, label }) => <option key={code} value={code}>{spokenLabels[code] ?? label}</option>)}
        </select>
      </label>
      <button type="button" className="outline-btn voice-swap" aria-label="Swap languages" title="Swap languages"
        disabled={listening || from === to} onClick={() => {
          setFrom(to);
          setTo(from);
          resetInput();
        }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
          strokeLinejoin="round" aria-hidden="true"><path d="M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4" /></svg>
      </button>
      <label>Translate speech to
        <select value={to} disabled={listening} onChange={(event) => {
          setTo(event.target.value);
          resetPlayback();
        }}>
          {voiceLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
    </div>
    <div className="voice-actions">
      {microphoneAvailable && <button type="button" className="primary-btn translate-icon-button"
        aria-label={microphoneLabel} title={microphoneLabel}
        disabled={nativeSpeech === null || localPhase === "finishing"} onClick={toggleListening}>
        <TranslateIcon name={listening ? "stop" : "microphone"} />
      </button>}
      <span className="translate-status" role="status">
        {(localPhase === "loading" && modelLoadingStatus[from]) || localSpeechStatus[localPhase] ||
          (listening ? localSpeechStatus.live : translating ? "Translating…" :
          !microphoneAvailable ? "Microphone access is unavailable in this browser." : "")}
      </span>
    </div>
    <div className="voice-fields">
      <label>Original
        <textarea ref={sourceField} value={source} lang={speechLocales[from]} dir="auto" rows={2} maxLength={maxLength}
          onChange={(event) => {
            const session = recognition.current;
            recognition.current = null;
            session?.abort();
            setListening(false);
            setLocalPhase("");
            resetPlayback();
            setSource(event.target.value);
          }} />
      </label>
      <div className="voice-output">
        <span>Translation</span>
        <div className="voice-result" lang={speechLocales[to]} dir="auto" aria-live="polite">{result}</div>
      </div>
    </div>
    {result && <div className="voice-actions">
      <button type="button" className="primary-btn translate-icon-button" aria-label={playbackLabel}
        title={playbackLabel} disabled={playing || listening} onClick={playResult}>
        <TranslateIcon name="speaker" />
      </button>
    </div>}
    {service && !ready && <p className="translate-status">Online voice translation is unavailable.</p>}
    {(error || translationError) && <p className="translate-status" role="alert">{error || translationError}</p>}
  </section>;
}
