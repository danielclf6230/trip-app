import { useEffect, useRef, useState } from "react";
import { translateLines } from "./api";

const requestInterval = 1800;
const typingDelay = 350;

export function useVoiceTranslation({ tripId, from, to, source, listening, ready }) {
  const [result, setResult] = useState("");
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const latest = useRef({ text: "", listening: false, delay: typingDelay });
  const scheduleCurrent = useRef(null);
  const lastStarted = useRef(-Infinity);

  useEffect(() => {
    const delay = latest.current.listening && !listening ? 0 : typingDelay;
    latest.current = { text: source.trim(), listening, delay };
    scheduleCurrent.current?.();
  }, [source, listening]);

  useEffect(() => {
    let timer;
    let pending;
    let requested = "";
    setResult("");
    setTranslating(false);
    setTranslationError("");

    async function translate() {
      timer = undefined;
      const { text, listening: live } = latest.current;
      if (live || !text || text === requested) return;
      requested = text;
      const controller = new AbortController();
      pending = controller;
      lastStarted.current = performance.now();
      setTranslating(true);
      setTranslationError("");
      try {
        const { lines } = await translateLines(tripId, from, to, [text], controller.signal);
        if (pending === controller && latest.current.text === text) setResult(lines[0]);
      } catch (error) {
        if (pending === controller && latest.current.text === text) {
          setTranslationError(error.message || "Couldn’t translate. Try again.");
        }
      } finally {
        if (pending === controller) {
          pending = null;
          setTranslating(false);
          schedule();
        }
      }
    }

    function schedule() {
      const { text, listening: live, delay } = latest.current;
      if (live || !text) {
        clearTimeout(timer);
        timer = undefined;
        pending?.abort();
        pending = null;
        requested = "";
        setResult("");
        setTranslating(false);
        setTranslationError("");
      } else if (from === to) {
        setResult(text);
      } else if (ready && !pending) {
        clearTimeout(timer);
        timer = undefined;
        if (requested !== text) {
          const wait = Math.max(requestInterval - (performance.now() - lastStarted.current), delay);
          timer = setTimeout(translate, wait);
        }
      }
    }

    scheduleCurrent.current = schedule;
    schedule();
    return () => {
      scheduleCurrent.current = null;
      clearTimeout(timer);
      pending?.abort();
      pending = null;
    };
  }, [tripId, from, to, ready]);

  return { result, translating, translationError };
}
