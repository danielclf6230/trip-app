import PDFDocument, { registerStdFonts } from "pdfkit";
import helvetica from "pdfkit/standard-fonts/Helvetica";
import helveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import timesBold from "pdfkit/standard-fonts/TimesBold";
import { gunzipSync } from "fflate";
import { formatMoney, paidTotals } from "./receiptDetails.js";

const width = 595.28;
const height = 841.89;
const margin = 48;
const contentWidth = width - margin * 2;
const ink = "#1a3838";
const muted = "#4f635e";
const accent = "#a14030";
const rule = "#ded6c9";
const paper = "#fcfaf5";
const pale = "#f2ede3";

const printableStop = (stop) => stop.place || stop.time || stop.duration || stop.note || stop.checked;
const cleanText = (value) => String(value ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[\x00-\x08\x0B-\x1F]/g, "");
registerStdFonts(helvetica, helveticaBold, timesBold);

function dateLabel(value, options) {
  if (!value) return "";
  const date = new Date(value + "T12:00:00Z");
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("en", { ...options, timeZone: "UTC" }).format(date);
}

function tripRange(trip) {
  return [trip.startDate, trip.endDate].filter(Boolean).map((date) =>
    dateLabel(date, { month: "long", day: "numeric", year: "numeric" }),
  ).join("  -  ");
}

function wrap(text, measure, maxWidth) {
  const words = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null;
  return text.split("\n").flatMap((paragraph) => {
    const lines = [];
    let line = "";
    const segments = words ? Array.from(words.segment(paragraph), ({ segment }) => segment) : [...paragraph];
    for (const segment of segments) {
      if (measure(line + segment) <= maxWidth) {
        line += segment;
      } else {
        if (line.trim()) lines.push(line.trimEnd());
        line = "";
        for (const character of segment.trimStart()) {
          if (measure(line + character) > maxWidth && line) {
            lines.push(line);
            line = "";
          }
          line += character;
        }
      }
    }
    return [...lines, line.trimEnd()];
  });
}

export async function createTripReport({ trip, days, receipts, members, fontBytes }) {
  const doc = new PDFDocument({
    autoFirstPage: false, bufferPages: true, size: [width, height], margin: 0,
    info: { Title: trip.tripName + " | Trip Report", Creator: "Trip Tools" },
  });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(new Blob(chunks, { type: "application/pdf" })));
    doc.on("error", reject);
  });
  const bodyFont = "Body";
  const heading = "Times-Bold";
  const labelFont = "Helvetica-Bold";
  const bytes = new Uint8Array(fontBytes);
  doc.registerFont(bodyFont, bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  let y;

  function text(value, x, top, size, font = bodyFont, color = ink) {
    if (value) doc.font(font).fontSize(size).fillColor(color).text(cleanText(value), x, top, { lineBreak: false });
  }
  function line(top, color = rule) {
    doc.lineWidth(0.7).strokeColor(color).moveTo(margin, top).lineTo(width - margin, top).stroke();
  }
  function background(x, top, w, h, color) {
    doc.rect(x, top, w, h).fill(color);
  }
  function nextPage() {
    doc.addPage();
    background(0, 0, width, height, paper);
    background(0, 0, width, 6, accent);
    text("TRIP TOOLS", margin, 28, 9, labelFont, accent);
    text("TRIP REPORT", width - margin - 72, 28, 8, labelFont, muted);
    line(46);
    y = 64;
  }
  function ensure(space) {
    if (y + space > height - 62) nextPage();
  }
  function paragraph(value, { size = 10, leading = 15, indent = 0, color = ink } = {}) {
    doc.font(bodyFont).fontSize(size);
    const lines = wrap(cleanText(value), (item) => doc.widthOfString(item), contentWidth - indent);
    for (const item of lines) {
      ensure(leading);
      text(item, margin + indent, y, size, bodyFont, color);
      y += leading;
    }
  }
  function section(title) {
    ensure(75);
    y += 18;
    line(y);
    y += 12;
    text(title, margin, y, 23, heading);
    y += 37;
  }

  nextPage();
  y += 12;
  paragraph(trip.tripName, { size: 31, leading: 41 });
  const destination = [trip.city, trip.country].filter(Boolean).join(", ");
  if (destination) paragraph(destination, { size: 16, leading: 23, color: accent });
  if (tripRange(trip)) paragraph(tripRange(trip), { size: 11, leading: 18, color: muted });
  y += 18;

  const stops = days.flatMap((day) => day.items.filter(printableStop));
  const counts = [
    [days.length, "ITINERARY DAYS"], [stops.length, "SCHEDULED STOPS"],
    [stops.filter((item) => item.checked).length, "VISITED"],
  ];
  background(margin, y, contentWidth, 63, pale);
  counts.forEach(([count, label], index) => {
    const x = margin + 16 + index * contentWidth / counts.length;
    text(String(count), x, y + 8, 22, heading);
    text(label, x, y + 39, 8, labelFont, accent);
  });
  y += 78;
  if (members.length) {
    text("TRAVELING TOGETHER", margin, y, 8, labelFont, accent);
    y += 15;
    paragraph(members.map((member) => member.name).join(", "), { color: muted });
  }

  section("Itinerary");
  if (!days.length) paragraph("No dates are scheduled.");
  for (const [index, day] of days.entries()) {
    ensure(74);
    const date = dateLabel(day.date, { weekday: "long", month: "long", day: "numeric" });
    background(margin, y, contentWidth, 33, pale);
    text("DAY " + String(index + 1).padStart(2, "0"), margin + 10, y + 11, 9, labelFont, accent);
    text(date, margin + 63, y + 8, 12);
    if (day.completed) text("COMPLETE", width - margin - 68, y + 12, 8, labelFont, muted);
    y += 42;
    const items = day.items.filter(printableStop);
    if (!items.length) paragraph("No stops scheduled.", { indent: 10, color: muted });
    for (const stop of items) {
      ensure(36);
      const time = stop.time ? stop.time + "  |  " : "";
      paragraph(time + (stop.place || "Untitled stop"), { size: 11, leading: 17, indent: 10 });
      const details = [stop.duration, stop.checked ? "Visited" : ""].filter(Boolean).join("  |  ");
      if (details) paragraph(details, { size: 9, leading: 13, color: accent, indent: 10 });
      if (stop.note) paragraph(stop.note, { indent: 10, color: muted });
      y += 5;
    }
    y += 9;
  }

  if (trip.notes.trim()) {
    section("Trip notes");
    paragraph(trip.notes);
  }
  if (trip.shopping.length || trip.shoppingBudget) {
    section("Shopping & packing");
    const currency = trip.shoppingCurrency || "CAD";
    if (trip.shoppingBudget) paragraph("Budget   " + formatMoney(trip.shoppingBudget, currency), { color: accent });
    for (const item of trip.shopping) {
      paragraph((item.checked ? "[Done]  " : "[ ]  ") + item.text +
        (item.price ? "  |  " + formatMoney(item.price, currency) : ""));
    }
  }
  if (receipts.length) {
    section("Shared expenses");
    for (const total of paidTotals(receipts)) {
      paragraph(total.payerName + " paid " + formatMoney(total.amount, total.currency), { color: accent });
    }
    y += 9;
    for (const receipt of receipts) {
      ensure(36);
      paragraph(receipt.title + "  |  " + formatMoney(receipt.amount, receipt.currency));
      const uploaded = dateLabel(receipt.createdAt?.slice(0, 10), { month: "short", day: "numeric", year: "numeric" });
      paragraph("Paid by " + receipt.payerName + (uploaded ? "  |  Uploaded " + uploaded : ""), { size: 9, color: muted });
      y += 5;
    }
  }
  const selections = (trip.travelers ?? []).filter((person) => trip.wheelResults?.[person.id]);
  if (selections.length) {
    section("Who pays?");
    for (const person of selections) paragraph(person.name + "  |  Selected " + trip.wheelResults[person.id] + " times");
  }

  const pages = doc.bufferedPageRange().count;
  for (let index = 0; index < pages; index += 1) {
    doc.switchToPage(index);
    line(height - 43);
    text("Trip Tools  /  " + [...cleanText(trip.tripName)].slice(0, 56).join(""), margin, height - 32, 8, bodyFont, muted);
    text(String(index + 1) + " / " + pages, width - margin - 34, height - 32, 8, labelFont, muted);
  }

  doc.end();
  return result;
}
