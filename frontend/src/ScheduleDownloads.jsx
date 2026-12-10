import { useState } from "react";
import { loadMembers, loadReceipts } from "./api";
import { downloadFile, tripFileName } from "./downloadFile";
import { exportScheduleCsv } from "./scheduleBackup";

export default function ScheduleDownloads({ trip, days, tripId }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const name = tripFileName(trip.tripName);

  async function saveCsv(event) {
    event.currentTarget.closest("details").open = false;
    setBusy("Saving CSV…");
    setError("");
    try {
      await downloadFile(exportScheduleCsv(trip), "text/csv;charset=utf-8", name + " - Schedule Backup.csv");
    } catch (failure) {
      setError("Could not save the schedule backup. " + (failure.message ?? failure));
    } finally {
      setBusy("");
    }
  }

  async function savePdf(event) {
    event.currentTarget.closest("details").open = false;
    setBusy("Creating PDF…");
    setError("");
    try {
      const [{ createTripReport }, { receipts }, members, font] = await Promise.all([
        import("./tripReport"), loadReceipts(tripId, false), loadMembers(tripId),
        fetch(import.meta.env.BASE_URL + "report-fonts/NotoSansHK-Regular.bin"),
      ]);
      if (!font.ok) throw new Error("The report font could not be loaded.");
      const pdf = await createTripReport({ trip, days, receipts, members, fontBytes: await font.arrayBuffer() });
      setBusy("Saving PDF…");
      await downloadFile(pdf, "application/pdf", name + " - Trip Report.pdf");
    } catch (failure) {
      setError("Could not export the report. " + (failure.message ?? failure));
    } finally {
      setBusy("");
    }
  }

  return <>
    <details className="schedule-download">
      <summary className="outline-btn">{busy || "Download"}</summary>
      <div>
        <button type="button" disabled={Boolean(busy)} onClick={saveCsv}>CSV schedule backup</button>
        <button type="button" disabled={Boolean(busy)} onClick={savePdf}>PDF trip report</button>
      </div>
    </details>
    {error && <span className="import-error" role="alert">{error}</span>}
  </>;
}
