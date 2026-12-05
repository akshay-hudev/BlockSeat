// Accessible seat picker: every seat is a toggle button with a full text label, and
// non-resellable seats are marked by a dashed outline plus text, not colour alone.
import React, { useMemo } from "react";
import { rupees } from "../lib/format";

export default function SeatMap({ seats, selected, onToggle, maxSelectable }) {
  const sections = useMemo(() => {
    const bySection = new Map();
    for (const seat of seats) {
      if (!bySection.has(seat.section)) bySection.set(seat.section, { name: seat.section, rows: new Map() });
      const section = bySection.get(seat.section);
      if (!section.rows.has(seat.row)) section.rows.set(seat.row, []);
      section.rows.get(seat.row).push(seat);
    }
    return [...bySection.values()];
  }, [seats]);

  const limitReached = selected.length >= maxSelectable;

  return (
    <div>
      <div className="seat-legend" aria-hidden="true">
        <span>
          <i className="legend-swatch" /> Available
        </span>
        <span>
          <i className="legend-swatch selected" /> Selected
        </span>
        <span>
          <i className="legend-swatch taken" /> Unavailable
        </span>
        <span>
          <i className="legend-swatch locked" /> Non-transferable (cannot be resold)
        </span>
      </div>
      <div className="seat-map-scroll">
        {sections.map((section) => {
          const rows = [...section.rows.entries()];
          const sample = rows[0][1][0];
          const sectionSeats = rows.flatMap(([, list]) => list);
          const available = sectionSeats.filter((s) => s.available).length;
          const prices = sectionSeats.map((s) => s.price);
          const low = Math.min(...prices);
          const high = Math.max(...prices);
          return (
            <section className="seat-section" key={section.name} aria-labelledby={`section-${section.name}`}>
              <div className="seat-section-header">
                <h3 id={`section-${section.name}`}>
                  {section.name} stand <span className="muted small">· {sample.category.replace(" (concession)", "")}</span>
                </h3>
                <span className="small muted">
                  {low === high ? rupees(low) : `${rupees(low)} to ${rupees(high)}`} · {available} available
                </span>
              </div>
              {rows.map(([row, rowSeats]) => (
                <div className="seat-row" key={row} role="group" aria-label={`Row ${row}, ${rupees(rowSeats[0].price)} per seat${rowSeats[0].resellable ? "" : ", non-transferable"}`}>
                  <span className="seat-row-label" aria-hidden="true">
                    {row}
                  </span>
                  <div className="seat-row-seats">
                    {rowSeats.map((seat) => {
                      const isSelected = selected.includes(seat.seatId);
                      const disabled = !seat.available || (!isSelected && limitReached);
                      const label = [
                        `Seat ${seat.seatId}`,
                        rupees(seat.price),
                        seat.available ? "available" : "unavailable",
                        seat.resellable ? null : "non-transferable",
                      ]
                        .filter(Boolean)
                        .join(", ");
                      return (
                        <button
                          key={seat.seatId}
                          type="button"
                          className={`seat${seat.resellable ? "" : " seat-locked"}`}
                          aria-pressed={isSelected}
                          aria-label={label}
                          title={label}
                          disabled={disabled}
                          onClick={() => onToggle(seat.seatId)}
                        >
                          {seat.seatId.split("-")[1]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
