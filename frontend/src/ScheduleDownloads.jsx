import { useState } from "react";
import { loadMembers, loadReceipts } from "./api";
import { downloadFile, tripFileName } from "./downloadFile";
import { exportScheduleCsv } from "./scheduleBackup";

export default function ScheduleDownloads({ trip, days, tripId }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = tripFileName(trip.tripName);

  function saveCsv(event) {
    event.currentTarget.closest("details").open = false;
    setError("");
    downloadFile(exportScheduleCsv(trip), "text/csv;charset=utf-8", name + " - Schedule Backup.csv");
  }

  async function savePdf(event) {
    event.currentTarget.closest("details").open = false;
    setBusy(true);
    setError("");
    try {
      const [{ createTripReport }, { receipts }, members, font] = await Promise.all([
        import("./tripReport"), loadReceipts(tripId, false), loadMembers(tripId),
        fetch(import.meta.env.BASE_URL + "report-fonts/NotoSansHK-Regular.bin"),
      ]);
      if (!font.ok) throw new Error("The report font could not be loaded.");
      const pdf = await createTripReport({ trip, days, receipts, members, fontBytes: await font.arrayBuffer() });
      downloadFile(pdf, "application/pdf", name + " - Trip Report.pdf");
    } catch (failure) {
      setError("Could not create the report. " + failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <details className="schedule-download">
      <summary className="outline-btn">{busy ? "Creating PDF…" : "Download"}</summary>
      <div>
        <button type="button" onClick={saveCsv}>CSV schedule backup</button>
        <button type="button" disabled={busy} onClick={savePdf}>PDF trip report</button>
      </div>
    </details>
    {error && <span className="import-error" role="alert">{error}</span>}
  </>;
}
