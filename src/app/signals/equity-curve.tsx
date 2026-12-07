"use client";

// The running sum of the rule's trades as a stepped line. Drawn in real pixels
// for the width it gets, so the labels stay readable on a phone. Pointing at
// the chart, or the arrow keys when it has focus, shows one trade: its day,
// its own result and the sum after it.
import { useEffect, useMemo, useRef, useState } from "react";

export interface CurvePoint {
  /** Exit time, UTC ms. */
  readonly time: number;
  /** The sum after this trade, R. */
  readonly sum: number;
  /** This trade's own result, R. */
  readonly r: number;
  /** The exit day as text, formatted on the server. */
  readonly date: string;
}

export interface CurveProps {
  readonly points: readonly CurvePoint[];
  readonly from: number;
  readonly to: number;
  /** Where the second check period begins, UTC ms. */
  readonly split: number;
  /** The first day of each year inside the span. */
  readonly years: readonly { readonly time: number; readonly label: string }[];
  readonly summary: string;
}

const HEIGHT = 240;
const PAD = { left: 40, right: 62, top: 18, bottom: 26 };

const signed = (value: number, digits: number): string =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export function EquityCurve({ points, from, to, split, years, summary }: CurveProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [at, setAt] = useState<number | null>(null);

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    // The observer reports the size once right away, then on every change.
    const observer = new ResizeObserver(() => setWidth(Math.max(280, Math.round(element.clientWidth))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    const sums = points.map((point) => point.sum);
    const low = Math.min(0, ...sums);
    const high = Math.max(0, ...sums);
    const span = high - low || 1;
    const x = (time: number): number => PAD.left + ((time - from) * (width - PAD.left - PAD.right)) / (to - from);
    const y = (sum: number): number => PAD.top + ((high - sum) * (HEIGHT - PAD.top - PAD.bottom)) / span;
    // The sum is flat between trades and steps at each exit.
    let line = `M${x(from).toFixed(1)},${y(0).toFixed(1)}`;
    let previous = 0;
    for (const point of points) {
      line += ` L${x(point.time).toFixed(1)},${y(previous).toFixed(1)} L${x(point.time).toFixed(1)},${y(point.sum).toFixed(1)}`;
      previous = point.sum;
    }
    line += ` L${x(to).toFixed(1)},${y(previous).toFixed(1)}`;
    const area = `${line} L${x(to).toFixed(1)},${y(0).toFixed(1)} Z`;
    const step = span > 12 ? 5 : span > 5 ? 2 : 1;
    const ticks: number[] = [];
    for (let value = Math.ceil(low / step) * step; value <= high; value += step) ticks.push(value);
    return { x, y, line, area, ticks, last: previous };
  }, [points, from, to, width]);

  const { x, y, line, area, ticks, last } = geometry;
  const shown = at === null ? null : (points[at] ?? null);

  const nearest = (clientX: number): number | null => {
    const element = box.current;
    if (element === null || points.length === 0) return null;
    const time = from + ((clientX - element.getBoundingClientRect().left - PAD.left) * (to - from)) / (width - PAD.left - PAD.right);
    let best = 0;
    for (let index = 1; index < points.length; index += 1) {
      if (Math.abs((points[index] as CurvePoint).time - time) < Math.abs((points[best] as CurvePoint).time - time)) best = index;
    }
    return best;
  };

  return (
    <div
      ref={box}
      className="curve-wrap"
      tabIndex={0}
      role="group"
      aria-label={`${summary} Стрелки влево и вправо показывают сделки по одной.`}
      onPointerMove={(event) => setAt(nearest(event.clientX))}
      onPointerDown={(event) => setAt(nearest(event.clientX))}
      onPointerLeave={() => setAt(null)}
      onBlur={() => setAt(null)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setAt(null);
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const move = event.key === "ArrowLeft" ? -1 : 1;
        setAt((current) => Math.min(points.length - 1, Math.max(0, (current ?? (move < 0 ? points.length : -1)) + move)));
      }}
    >
      <svg className="curve" width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true">
        {ticks.map((value) => (
          <g key={value}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(value)} y2={y(value)} className={value === 0 ? "curve-zero" : "curve-grid"} />
            <text x={PAD.left - 8} y={y(value) + 4} textAnchor="end" className="curve-label">
              {value > 0 ? `+${value}` : value}
            </text>
          </g>
        ))}
        {years.map((year) => (
          <text key={year.time} x={x(year.time)} y={HEIGHT - 8} textAnchor="middle" className="curve-label">
            {year.label}
          </text>
        ))}
        <line x1={x(split)} x2={x(split)} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="curve-grid" />
        <text x={x(split) - 6} y={PAD.top - 5} textAnchor="end" className="curve-label">
          проверка 1
        </text>
        <text x={x(split) + 6} y={PAD.top - 5} className="curve-label">
          проверка 2
        </text>
        <path d={area} className="curve-area" />
        <path d={line} className="curve-line" />
        {shown === null ? (
          <>
            <circle cx={x(to)} cy={y(last)} r="4" className="curve-dot" />
            <text x={x(to) + 9} y={y(last) + 4} className="curve-end">
              {signed(last, 1)} R
            </text>
          </>
        ) : (
          <>
            <line x1={x(shown.time)} x2={x(shown.time)} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="curve-cross" />
            <circle cx={x(shown.time)} cy={y(shown.sum)} r="4" className="curve-dot" />
          </>
        )}
      </svg>
      {shown !== null && (
        <div
          className="curve-tip"
          role="status"
          style={x(shown.time) > width / 2 ? { right: width - x(shown.time) + 12 } : { left: x(shown.time) + 12 }}
        >
          <span className="curve-tip-date">{shown.date}</span>
          <strong>{signed(shown.sum, 2)} R</strong>
          <span>
            сделка {at === null ? "" : at + 1} из {points.length}: {signed(shown.r, 2)} R
          </span>
        </div>
      )}
    </div>
  );
}
