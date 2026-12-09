import { useEffect, useRef, useState } from "react";
import { deleteReceipt, editReceipt, loadMembers, loadReceipts, uploadReceipt } from "./api";
import { defaultOcrLanguage, imageCanvas, ocrLanguages, scanReceipt } from "./ocr";
import { formatMoney, paidTotals, receiptDetailsFromText } from "./receiptDetails";
import { useCamera } from "./useCamera";

const acceptedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"];
const acceptedFiles = acceptedTypes.join(",");

function emptyDraft(userId, currency) {
  return { title: "", amount: "", currency, payerId: userId, file: null, id: null };
}

export default function Receipts({ trip, tripId, account }) {
  const owner = Number(account.id);
  const [draft, setDraft] = useState(() => emptyDraft(owner, trip.shoppingCurrency || "CAD"));
  const [language, setLanguage] = useState(() => defaultOcrLanguage(trip));
  const [entries, setEntries] = useState([]);
  const [members, setMembers] = useState([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [attachment, setAttachment] = useState(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const viewer = useRef(null);
  const form = useRef(null);
  const scan = useRef(null);
  const written = useRef(0);
  const { video, camera, cameraError, start, stop } = useCamera();
  const editing = draft.id && !draft.file;

  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      const version = written.current;
      try {
        const response = await loadReceipts(tripId);
        if (!active || version !== written.current) return;
        setEntries(response.receipts);
        setCanManage(response.canManage);
      } catch (failure) {
        if (active && version === written.current) setError(failure.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadMembers(tripId).then((people) => {
      if (active) setMembers(people);
    }).catch((failure) => {
      if (active) setError(failure.message);
    });
    void refresh();
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      scan.current?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [tripId]);

  async function readTotal(file, selectedLanguage) {
    scan.current?.abort();
    const controller = new AbortController();
    scan.current = controller;
    setStatus("Reading receipt…");
    try {
      const result = receiptDetailsFromText(await scanReceipt(file, selectedLanguage, controller.signal), selectedLanguage);
      if (controller.signal.aborted) return;
      setDraft((current) => current.file === file ? {
        ...current, title: current.title || result.title, amount: current.amount || result.amount,
        currency: result.currency && current.currency === (trip.shoppingCurrency || "CAD") ? result.currency : current.currency,
      } : current);
      setStatus(result.amount ? "Total found. Check the amount and currency before saving." : "Total unclear. Enter the amount from the receipt.");
    } catch {
      if (!controller.signal.aborted) setStatus("Could not read the receipt. Enter the amount manually.");
    }
  }

  function choose(file) {
    if (!file) return;
    if (!acceptedTypes.includes(file.type) || file.size > 10 * 1024 * 1024) {
      setError("Choose a JPEG, PNG, WebP, GIF or PDF up to 10 MB.");
      return;
    }
    if (cameraOpen) { setCameraOpen(false); stop(); }
    setError("");
    setDraft({ ...emptyDraft(owner, trip.shoppingCurrency || "CAD"), file, id: crypto.randomUUID() });
    void readTotal(file, language);
  }

  function captureReceipt() {
    try {
      imageCanvas(video.current, 2200).toBlob((image) => {
        if (!image) return setError("Could not capture a photo.");
        choose(new File([image], "receipt.jpg", { type: "image/jpeg" }));
      }, "image/jpeg", 0.92);
    } catch (failure) {
      setError(failure.message);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (busy || (!editing && !draft.file)) return;
    const amount = Number(draft.amount);
    if (!draft.amount.trim() || !Number.isFinite(amount) || amount < 0 || amount > 100000000 ||
        !/^[A-Z]{3}$/.test(draft.currency)) {
      setError("Enter a valid amount and a three-letter currency such as JPY.");
      return;
    }
    setBusy(true);
    setError("");
    scan.current?.abort();
    const details = {
      id: draft.id, title: draft.title.trim() || "Receipt",
      amount, currency: draft.currency, payerId: draft.payerId,
    };
    try {
      const { receipt } = editing
        ? await editReceipt(tripId, draft.id, details)
        : await uploadReceipt(tripId, draft.file, details);
      written.current += 1;
      setEntries((current) => editing ? current.map((entry) => entry.id === receipt.id
        ? { ...receipt, url: entry.url } : entry) : [...current.filter((entry) => entry.id !== receipt.id), receipt]);
      setDraft(emptyDraft(owner, trip.shoppingCurrency || "CAD"));
      setStatus("Receipt saved.");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const people = [...members];
  if (!people.some((person) => person.id === owner)) people.unshift({ id: owner, name: account.name });
  if (editing && !people.some((person) => person.id === draft.payerId)) {
    people.push({ id: draft.payerId, name: entries.find((entry) => entry.id === draft.id)?.payerName || "Former member" });
  }
  const change = (values) => setDraft((current) => ({ ...current, ...values }));

  async function remove() {
    if (!attachment || busy) return;
    const id = attachment.id;
    setBusy(true);
    try {
      await deleteReceipt(tripId, id);
      written.current += 1;
      setEntries((current) => current.filter((entry) => entry.id !== id));
      if (draft.id === id) setDraft(emptyDraft(owner, trip.shoppingCurrency || "CAD"));
      viewer.current.close();
      setStatus("Receipt removed.");
    } catch (failure) {
      setError(failure.message);
      viewer.current.close();
    } finally {
      setBusy(false);
    }
  }

  return <section className="trip-receipts" aria-labelledby="receipts-title">
    <header><h2 id="receipts-title">Shared receipts</h2><p>Track what each person paid in each currency.</p></header>
    <div className="trip-tool-actions">
      <label className="outline-btn trip-file-button">Upload receipt
        <input type="file" accept={acceptedFiles} onChange={(event) => {
          choose(event.target.files?.[0]); event.target.value = "";
        }} />
      </label>
      <button type="button" className="outline-btn" onClick={() => { setCameraOpen(true); void start(); }}>Use camera</button>
    </div>
    <div hidden={!cameraOpen} className="trip-receipt-camera">
      <video ref={video} muted playsInline aria-label="Receipt camera preview" />
      {cameraError && <p role="alert">{cameraError}</p>}
      <div className="trip-tool-actions">
        <button type="button" className="primary-btn" disabled={camera !== "on"} onClick={captureReceipt}>Take photo</button>
        <label className="outline-btn trip-file-button">Open device camera
          <input type="file" accept="image/*" capture="environment" onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) choose(file);
          }} />
        </label>
        <button type="button" className="outline-btn" onClick={() => { setCameraOpen(false); stop(); }}>Close camera</button>
      </div>
    </div>
    {(draft.file || editing) && <form className="trip-receipt-form" onSubmit={save} ref={form}>
      {draft.file && <div className="trip-tool-actions receipt-ocr-row">
        <span>{draft.file.name}</span>
        <label>Receipt language <select value={language} onChange={(event) => setLanguage(event.target.value)}>
          {ocrLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select></label>
        <button type="button" className="outline-btn" onClick={() => void readTotal(draft.file, language)}>Read total again</button>
      </div>}
      <label>Receipt name<input maxLength={120} value={draft.title} onChange={(event) => change({ title: event.target.value })} placeholder="Restaurant or expense" /></label>
      <label>Total<input type="number" inputMode="decimal" min="0" step="any" max="100000000" required value={draft.amount} onChange={(event) => change({ amount: event.target.value })} /></label>
      <label>Currency<input value={draft.currency} maxLength={3} required aria-label="Receipt currency" onChange={(event) => change({ currency: event.target.value.toUpperCase() })} /></label>
      <label>Paid by<select value={draft.payerId} onChange={(event) => change({ payerId: Number(event.target.value) })}>
        {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <div className="trip-tool-actions">
        <button type="submit" className="primary-btn" disabled={busy}>{editing ? "Save changes" : "Save receipt"}</button>
        <button type="button" className="outline-btn" disabled={busy} onClick={() => {
          scan.current?.abort(); setDraft(emptyDraft(owner, trip.shoppingCurrency || "CAD")); setStatus(""); setError("");
        }}>Cancel</button>
      </div>
    </form>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="import-error">{error}</p>}
    {entries.length ? <>
      <ul className="receipt-list">
        {[...entries].reverse().map((entry) => <li key={entry.id}>
          <button className="receipt-name" onClick={() => { setAttachment(entry); viewer.current.showModal(); }}>
            <strong>{entry.title}</strong><span>Paid by {entry.payerName}</span>
          </button>
          <strong>{formatMoney(entry.amount, entry.currency)}</strong>
        </li>)}
      </ul>
      <h3>Paid totals</h3>
      <ul className="receipt-list">
        {paidTotals(entries).map((entry, index) => <li key={index}>
          <span>{entry.payerName}</span><strong>{formatMoney(entry.amount, entry.currency)}</strong>
        </li>)}
      </ul>
    </> : <p>{loading ? "Loading receipts…" : "No receipts yet."}</p>}
    <dialog className="stop-notes-dialog receipt-viewer" ref={viewer} onClose={() => setAttachment(null)} aria-label="Receipt details">
      {attachment && <>
        <header><h3>{attachment.title}</h3><button type="button" aria-label="Close receipt" onClick={() => viewer.current.close()}>×</button></header>
        <p>{formatMoney(attachment.amount, attachment.currency)} · Paid by {attachment.payerName}</p>
        {attachment.url && (attachment.contentType === "application/pdf"
          ? <a href={attachment.url} target="_blank" rel="noreferrer">Open PDF receipt</a>
          : <img src={attachment.url} alt={"Receipt for " + attachment.title} />)}
        {(canManage || attachment.uploadedBy === owner) && <footer>
          <button className="outline-btn" type="button" onClick={() => {
            scan.current?.abort(); setDraft({ ...attachment, amount: String(attachment.amount), file: null }); setStatus("");
            viewer.current.close(); requestAnimationFrame(() => form.current?.scrollIntoView({ block: "nearest" }));
          }}>Edit details</button>
          <button className="outline-btn" type="button" disabled={busy} onClick={() => {
            if (window.confirm("Remove this receipt from the shared trip?")) void remove();
          }}>Remove receipt</button>
        </footer>}
      </>}
    </dialog>
  </section>;
}
