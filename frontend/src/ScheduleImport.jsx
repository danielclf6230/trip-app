import { useRef, useState } from 'react';
import { downloadFile } from './downloadFile';
import { parseScheduleCsv } from './scheduleCsv';
import { isScheduleBackup, maxBackupSize, parseScheduleBackup } from './scheduleBackup';

export default function ScheduleImport({ days, onImport, onRestore }) {
  const dialog = useRef(null);
  const instructionsBox = useRef(null);
  const uploadAttempt = useRef(0);
  const [source, setSource] = useState('');
  const [filename, setFilename] = useState('');
  const [stops, setStops] = useState(null);
  const [backup, setBackup] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');

  const dayRule = days.length
    ? 'Use one row per stop. Match each day number to these trip dates:\n' +
      days.map((day, index) => (index + 1) + ' = ' + day.date).join('\n')
    : 'Use one row per stop and number the itinerary days starting at 1.';
  const instructions = [
    'Convert the attached itinerary into a UTF-8 CSV using the attached template. Return only the CSV file or its contents, without Markdown fences.',
    'Required headers: day,place,time,duration,note',
    dayRule,
    'Use 24-hour HH:MM times. Leave missing times, durations, or notes empty. Keep the itinerary’s language.',
    'Quote values containing commas, newlines, or quotation marks. Escape quotation marks inside a quoted value by doubling them.',
    'Keep place names to 160 characters, durations to 80 characters, and notes to 500 characters.',
    'Omit the template’s example rows. Do not invent places or times. If the itinerary does not match the trip dates, ask me to clarify before producing the CSV.',
  ].join('\n\n');

  function reset() {
    uploadAttempt.current += 1;
    setSource('');
    setFilename('');
    setStops(null);
    setBackup(null);
    setError('');
    setBusy(false);
    setCopyStatus('');
  }

  async function loadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    reset();
    const attempt = uploadAttempt.current;
    if (file.size > maxBackupSize) {
      setError('Choose a CSV smaller than 1 MB.');
      return;
    }
    setBusy(true);
    try {
      const csv = await file.text();
      if (attempt !== uploadAttempt.current) return;
      if (!csv.trim()) {
        setError('This CSV is empty.');
        return;
      }
      setSource(csv);
      setFilename(file.name);
    } catch {
      if (attempt === uploadAttempt.current) setError('Could not read this file.');
    } finally {
      if (attempt === uploadAttempt.current) setBusy(false);
    }
  }

  function review() {
    try {
      if (isScheduleBackup(source)) setBackup(parseScheduleBackup(source));
      else setStops(parseScheduleCsv(source, days));
      setError('');
    } catch (failure) {
      setError(failure.message);
    }
  }

  function confirm(restoreMissing) {
    try {
      if (backup) onRestore(backup);
      else onImport(stops, restoreMissing);
      dialog.current.close();
    } catch (failure) {
      setError(failure.message);
    }
  }

  async function copyInstructions() {
    try {
      await navigator.clipboard.writeText(instructions);
      setCopyStatus('Copied to clipboard.');
    } catch {
      instructionsBox.current?.focus();
      instructionsBox.current?.select();
      setCopyStatus('Use your device’s Copy command to copy the selected instructions.');
    }
  }

  async function template() {
    setError('');
    try {
      await downloadFile('\uFEFFday,place,time,duration,note\r\n1,Senso-ji Temple,09:00,1 hour,Explore the temple\r\n1,"Lunch, near the station",12:00,1 hour,\r\n',
        'text/csv;charset=utf-8', 'trip-schedule-template.csv');
    } catch (failure) {
      setError('Could not save the CSV template. ' + (failure.message ?? failure));
    }
  }

  return <>
    <button type="button" className="outline-btn" onClick={() => dialog.current.showModal()}>Import CSV</button>
    <dialog ref={dialog} className="schedule-import-dialog" aria-labelledby="schedule-import-title"
      onClose={reset} onClick={(event) => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <header>
        <h3 id="schedule-import-title">Import your schedule</h3>
        <button type="button" className="modal-close" aria-label="Close import" onClick={() => dialog.current.close()}>&#215;</button>
      </header>
      <div className="schedule-import-body">
        <p>Upload a schedule CSV or a Trip Tools backup, then review it before importing.</p>
        <div className="schedule-import-actions">
          <label className="outline-btn trip-file-button">Upload CSV<input type="file" accept=".csv,text/csv" onChange={loadFile} disabled={busy} /></label>
          <button type="button" className="outline-btn" onClick={template}>CSV Template</button>
        </div>
        {filename && <p className="schedule-import-filename" role="status">{filename}</p>}
        {!stops && !backup && <section className="schedule-import-instructions" aria-labelledby="schedule-instructions-title">
          <div className="schedule-instructions-header">
            <h4 id="schedule-instructions-title">CSV instructions</h4>
            <button type="button" className="outline-btn" onClick={copyInstructions}>Copy</button>
          </div>
          <p>To generate a CSV with AI, provide your itinerary, the CSV template, and these instructions.</p>
          <textarea ref={instructionsBox} aria-labelledby="schedule-instructions-title" readOnly value={instructions} rows={7} />
          {copyStatus && <p role="status">{copyStatus}</p>}
        </section>}
        {error && <p role="alert" className="import-error">{error}</p>}
        {backup && <section className="schedule-import-preview">
          <h4>Schedule backup</h4>
          <p>{backup.days.length} saved dates · {backup.days.reduce((count, day) => count + day.items.filter((item) => item.place).length, 0)} places</p>
          {backup.startDate && backup.endDate && backup.startDate <= backup.endDate &&
            <p>Restores the trip dates to {backup.startDate} through {backup.endDate}.</p>}
          <p>Missing days and stops are added. Stops you already have keep their current details.</p>
        </section>}
        {stops && <section className="schedule-import-preview">
          <h4>Review {stops.length} stops</h4>
          <p>Restore missing stops adds places from this CSV and keeps existing stops and checkmarks. Replace schedule clears every day in the current date range before importing.</p>
          {days.map((day) => {
            const items = stops.filter((stop) => stop.date === day.date);
            if (!items.length) return null;
            return <div key={day.id}>
              <b>{day.date}</b>
              {items.map((stop, index) => <div className="import-stop" key={index}>
                <time>{stop.time || 'No time'}</time>
                <span>{stop.place}{stop.duration && <small>{stop.duration}</small>}{stop.note && <small>{stop.note}</small>}</span>
              </div>)}
            </div>;
          })}
        </section>}
      </div>
      <footer>
        <button type="button" className="outline-btn" onClick={() => dialog.current.close()}>Cancel</button>
        {backup ? <button type="button" className="primary-btn" onClick={() => confirm(true)}>Restore backup</button> : stops ? <>
          <button type="button" className="outline-btn" onClick={() => confirm(false)}>Replace schedule</button>
          <button type="button" className="primary-btn" onClick={() => confirm(true)}>Restore missing stops</button>
        </> : <button type="button" className="primary-btn" disabled={busy || !source} onClick={review}>Review import</button>}
      </footer>
    </dialog>
  </>;
}
