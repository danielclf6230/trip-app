// Keep revisions inside the recognizer until successive passes agree on complete words.
export function createStableSpeech(locale, maxLength) {
  const words = globalThis.Intl.Segmenter && new Intl.Segmenter(locale, { granularity: "word" });
  let completed = "";
  let previous = "";
  let confirmed = "";

  return (text, final) => {
    if (final) {
      completed = [completed, text].filter(Boolean).join(" ").slice(0, maxLength);
      previous = "";
      confirmed = "";
      return completed;
    }

    let common = 0;
    while (common < text.length && text[common] === previous[common]) common += 1;
    let agreed = text.slice(0, common);
    if (words) {
      const boundary = (candidate) => words.segment(candidate).containing(common)?.index ?? common;
      agreed = text.slice(0, Math.min(boundary(previous), boundary(text)));
    } else if (common < text.length || common < previous.length) {
      agreed = agreed.replace(/[\p{L}\p{N}]+$/u, "");
    }
    agreed = agreed.trimEnd();
    if (agreed.length >= confirmed.length) confirmed = agreed;
    previous = text;
    return [completed, confirmed].filter(Boolean).join(" ").slice(0, maxLength);
  };
}
