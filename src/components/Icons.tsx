import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = (props: P) => ({
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  ...props,
});

/** The brand mark: a four-point spark with a cyan core. */
export const LogoGlyph = ({ size = 22, ...props }: { size?: number } & P) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" {...props}>
    <path
      d="M16 2.8 18.9 13.1 29.2 16 18.9 18.9 16 29.2 13.1 18.9 2.8 16 13.1 13.1Z"
      fill="currentColor"
    />
    <circle cx="16" cy="16" r="2.7" fill="#3ba6f1" />
  </svg>
);

/** Line-art version used as the empty-state sticker. */
export const SparkOutline = ({ size = 64, ...props }: { size?: number } & P) => (
  <svg width={size} height={size} viewBox="0 0 64 64" fill="none" {...props}>
    <path
      d="M32 6 37.4 26.6 58 32 37.4 37.4 32 58 26.6 37.4 6 32 26.6 26.6Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <circle cx="32" cy="32" r="4.4" fill="#3ba6f1" />
  </svg>
);

export const IconImage = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
    <circle cx="8.6" cy="8.6" r="1.4" />
    <path d="M20.5 15.2 15.4 10.1 5.2 20.4" />
  </svg>
);

export const IconVector = (p: P) => (
  <svg {...base(p)}>
    <path d="M4.5 19.5c6 0 4-14 9.5-14 4 0 4.2 8 5.8 10.2" />
    <rect x="2.6" y="17.6" width="4" height="4" rx="1" />
    <circle cx="19.8" cy="15.6" r="1.8" />
    <circle cx="14.2" cy="5.4" r="1.4" />
  </svg>
);

export const IconClipboard = (p: P) => (
  <svg {...base(p)}>
    <rect x="8.5" y="2.5" width="7" height="3.5" rx="1.2" />
    <path d="M15.5 4.5h2.2a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6.3a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h2.2" />
  </svg>
);

export const IconFolder = (p: P) => (
  <svg {...base(p)}>
    <path d="M3.5 7.2a2 2 0 0 1 2-2h3.6l1.9 2h7.5a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z" />
  </svg>
);

export const IconDownload = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5v11.2" />
    <path d="m7.5 10.6 4.5 4.4 4.5-4.4" />
    <path d="M4.2 19.2h15.6" />
  </svg>
);

export const IconCopy = (p: P) => (
  <svg {...base(p)}>
    <rect x="9" y="9" width="11.5" height="11.5" rx="2" />
    <path d="M5.2 15.2V5.6a2 2 0 0 1 2-2h9.6" />
  </svg>
);

export const IconCode = (p: P) => (
  <svg {...base(p)}>
    <path d="m9 8.2-3.8 3.8L9 15.8" />
    <path d="m15 8.2 3.8 3.8L15 15.8" />
  </svg>
);

export const IconGear = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2.8v2.1M12 19.1v2.1M4.5 12H2.4M21.6 12h-2.1M6.7 6.7 5.2 5.2M18.8 18.8l-1.5-1.5M17.3 6.7l1.5-1.5M5.2 18.8l1.5-1.5" />
  </svg>
);

export const IconClose = (p: P) => (
  <svg {...base(p)}>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export const IconCloud = (p: P) => (
  <svg {...base(p)}>
    <path d="M7.2 18a4 4 0 0 1-.6-7.95A6 6 0 0 1 18.2 9a3.5 3.5 0 0 1 .7 7z" />
  </svg>
);

export const IconChip = (p: P) => (
  <svg {...base(p)}>
    <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
    <path d="M9.5 3v2.5M14.5 3v2.5M9.5 18.5V21M14.5 18.5V21M3 9.5h2.5M3 14.5h2.5M18.5 9.5H21M18.5 14.5H21" />
  </svg>
);

export const IconServer = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="4" width="17" height="7" rx="2" />
    <rect x="3.5" y="13" width="17" height="7" rx="2" />
    <path d="M7 7.5h.01M7 16.5h.01" />
  </svg>
);

export const IconSpark = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6.2 6.2l2.1 2.1M15.7 15.7l2.1 2.1M17.8 6.2l-2.1 2.1M8.3 15.7l-2.1 2.1" />
  </svg>
);
