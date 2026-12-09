export const tripTabs = [
  ["shopping", "Shopping", "M4 8h16l1 13H3L4 8Zm4 2V7a4 4 0 0 1 8 0v3"],
  ["schedule", "Schedule", "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5 2 2 5-4"],
  ["exchange", "Exchange", "M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4"],
  ["wheel", "Who pays?", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0v18M4.2 7.5l15.6 9m0-9-15.6 9"],
  ["notes", "Notes", "M5 3h10l4 4v14H5zM15 3v5h4M8 12h8m-8 4h8"],
  ["translate", "Translate", "M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M8 9h8m-8 3h8m-8 3h5"],
];

export function TripTabIcon({ path }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d={path} />
  </svg>;
}

export default function TripSectionTitle({ tab, id, eyebrow, title, text, action, secondary }) {
  const path = tripTabs.find(([key]) => key === tab)?.[2];
  return (
    <header className="trip-section-heading">
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <div className="trip-section-title-row">
        <h2 id={id}>{path && <TripTabIcon path={path} />}<span>{title}</span></h2>
        {action}
      </div>
      {text && <p>{text}</p>}
      {secondary && <div className="trip-section-secondary">{secondary}</div>}
    </header>
  );
}
