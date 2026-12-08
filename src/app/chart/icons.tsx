// Small line icons of the chart's bar and legend. They take the colour of the
// text around them and are hidden from screen readers: the control's own name
// says what it does.
import type { ReactNode } from "react";

const FILL = { fill: "currentColor", stroke: "none" } as const;

const ICONS = {
  candles: (
    <>
      <path d="M5.5 2v2.5M5.5 12.5V16M12.5 3v3M12.5 11v4" />
      <rect x="3.5" y="4.5" width="4" height="8" rx="0.6" {...FILL} />
      <rect x="10.5" y="6" width="4" height="5" rx="0.6" {...FILL} />
    </>
  ),
  hollow: (
    <>
      <path d="M5.5 2v2.5M5.5 12.5V16M12.5 3v3M12.5 11v4" />
      <rect x="3.5" y="4.5" width="4" height="8" rx="0.6" />
      <rect x="10.5" y="6" width="4" height="5" rx="0.6" {...FILL} />
    </>
  ),
  bars: <path d="M5.5 3v12M3 6h2.5M5.5 12H8M12.5 2.5V14M10 11h2.5M12.5 5H15" />,
  line: <path d="M2 13.5l4.2-5.5 3.3 3L15.5 3.5" />,
  area: (
    <>
      <path d="M2 13.5l4.2-5.5 3.3 3L15.5 3.5V16H2z" {...FILL} opacity="0.28" />
      <path d="M2 13.5l4.2-5.5 3.3 3L15.5 3.5" />
    </>
  ),
  heikin: (
    <>
      <path d="M3.5 9v6.5M9 5v9M14.5 2v8" />
      <rect x="2" y="10.5" width="3" height="3.5" rx="0.6" {...FILL} />
      <rect x="7.5" y="6.5" width="3" height="5" rx="0.6" {...FILL} />
      <rect x="13" y="3.5" width="3" height="4.5" rx="0.6" {...FILL} />
    </>
  ),
  indicators: (
    <>
      <path d="M2 12.5c1.6-6.5 3.4-6.5 4.8-2.2s3 4.2 4.6-1 2.8-4.3 4.6-2.8" />
      <path d="M2 15.5h14" opacity="0.5" />
    </>
  ),
  level: (
    <>
      <path d="M1.5 9h4.7M11.8 9h4.7" />
      <circle cx="9" cy="9" r="2.3" />
    </>
  ),
  segment: (
    <>
      <path d="M5.2 12.8l7.6-7.6" />
      <circle cx="3.8" cy="14.2" r="1.9" />
      <circle cx="14.2" cy="3.8" r="1.9" />
    </>
  ),
  ray: (
    <>
      <path d="M5.2 12.8L16.5 1.5" />
      <circle cx="3.8" cy="14.2" r="1.9" />
    </>
  ),
  xline: (
    <>
      <path d="M1.5 16.5l15-15" />
      <circle cx="6.5" cy="11.5" r="1.7" {...FILL} />
      <circle cx="11.5" cy="6.5" r="1.7" {...FILL} />
    </>
  ),
  hray: (
    <>
      <path d="M6.2 9h10.3" />
      <circle cx="3.9" cy="9" r="2.3" />
    </>
  ),
  vline: (
    <>
      <path d="M9 1.5v4.7M9 11.8v4.7" />
      <circle cx="9" cy="9" r="2.3" />
    </>
  ),
  channel: (
    <>
      <path d="M1.5 10.5l10-7M6.5 14.5l10-7" />
      <path d="M4 12.5l10-7" opacity="0.45" strokeDasharray="1.5 2" />
    </>
  ),
  rect: (
    <>
      <rect x="3" y="4.5" width="12" height="9" rx="0.8" />
      <rect x="3" y="4.5" width="12" height="9" rx="0.8" {...FILL} opacity="0.2" />
    </>
  ),
  fib: <path d="M2 3h14M2 6.5h14M2 9.5h14M2 12h14M2 15h14M4.5 15L13.5 3" />,
  ruler: (
    <>
      <path d="M2 12.5L12.5 2 16 5.5 5.5 16z" />
      <path d="M5 9.5l1.6 1.6M7.5 7l1.6 1.6M10 4.5l1.6 1.6" />
    </>
  ),
  text: <path d="M3.5 4h11M9 4v11M6.5 15h5" />,
  arrow: <path d="M3 15L15 3M15 3H9.5M15 3v5.5" />,
  long: (
    <>
      <rect x="2.5" y="2.5" width="13" height="7" rx="0.6" {...FILL} opacity="0.3" />
      <rect x="2.5" y="9.5" width="13" height="6" rx="0.6" {...FILL} opacity="0.12" />
      <path d="M2.5 9.5h13M5 7.5l2-2 2 1.5 3-3" />
    </>
  ),
  short: (
    <>
      <rect x="2.5" y="2.5" width="13" height="6" rx="0.6" {...FILL} opacity="0.12" />
      <rect x="2.5" y="8.5" width="13" height="7" rx="0.6" {...FILL} opacity="0.3" />
      <path d="M2.5 8.5h13M5 10.5l2 2 2-1.5 3 3" />
    </>
  ),
  undo: <path d="M6 4.5L3 7.5l3 3M3 7.5h7.5a4 4 0 010 8H8" />,
  redo: <path d="M12 4.5l3 3-3 3M15 7.5H7.5a4 4 0 000 8H10" />,
  trash: <path d="M3 5h12M7 5V3h4v2M4.8 5l.8 10.5h6.8L13.2 5M7.6 8v4.6M10.4 8v4.6" />,
  sliders: (
    <>
      <path d="M2.5 5.5h6M13 5.5h2.5M2.5 12.5H5M9.5 12.5h6" />
      <circle cx="11" cy="5.5" r="1.9" />
      <circle cx="7.2" cy="12.5" r="1.9" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 9S4.3 4 9 4s7.5 5 7.5 5-2.8 5-7.5 5S1.5 9 1.5 9z" />
      <circle cx="9" cy="9" r="2.2" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M1.5 9S4.3 4 9 4s7.5 5 7.5 5-2.8 5-7.5 5S1.5 9 1.5 9z" opacity="0.55" />
      <path d="M3 3l12 12" />
    </>
  ),
  close: <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" />,
  expand: <path d="M3 7V3h4M11 3h4v4M15 11v4h-4M7 15H3v-4" />,
  collapse: <path d="M7 3v4H3M15 7h-4V3M11 15v-4h4M3 11h4v4" />,
  camera: (
    <>
      <path d="M2.5 6h2.7l1.1-1.7h5.4L12.8 6h2.7v8.5h-13z" />
      <circle cx="9" cy="10" r="2.5" />
    </>
  ),
  latest: <path d="M3.5 4.5L8 9l-4.5 4.5M9.5 4.5L14 9l-4.5 4.5" />,
  chevron: <path d="M5 7l4 4 4-4" />,
  check: <path d="M4 9.6l3.2 3.2L14 5.6" />,
  plus: <path d="M9 4v10M4 9h10" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="tv-icon"
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}
