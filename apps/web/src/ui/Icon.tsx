/** One icon family: 24 px grid, 1.75 px round strokes, no fills. Decorative: the button carries the name. */
const PATHS = {
  chevronLeft: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  rotateRight: "M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5",
  rotateLeft: "M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  collapse: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  list: "M4 6h16M4 12h16M4 18h10",
  panelRight: "M3 5h18v14H3zM15 5v14",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  pin: "M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7",
  close: "M6 6l12 12M18 6L6 18",
  back: "M10 6l-6 6 6 6M4 12h16",
  hand: "M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V5.5a1.5 1.5 0 0 1 3 0V12M14 11V7a1.5 1.5 0 0 1 3 0v6.5c0 3.6-2 6-5.5 6-2.6 0-4-1.3-5.2-3.2L4.5 13.3a1.4 1.4 0 0 1 2.3-1.5L8 13",
  pen: "M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19l-4 1zM14 7l3 3",
  highlighter: "M14 5l5 5-8 8-5 1 1-5 7-9zM4 21h8",
  line: "M5 19L19 5",
  arrow: "M5 19L19 5M9 5h10v10",
  circle: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
  rect: "M4 6h16v12H4z",
  text: "M5 6V4h14v2M12 4v16M9 20h6",
  mapPin: "M12 21s-6-5.6-6-10a6 6 0 1 1 12 0c0 4.4-6 10-6 10zM12 8.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  eraser: "M5 15L14 6l5 5-8 8H8zM12 8l5 5M8 20h12",
  undo: "M9 6L4 11l5 5M4 11h10a5 5 0 0 1 0 10h-3",
  redo: "M15 6l5 5-5 5M20 11H10a5 5 0 0 0 0 10h3",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  eyeOff: "M3 3l18 18M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 4M6.2 6.2A16 16 0 0 0 2 12s4 7 10 7c1.6 0 3-.4 4.3-1M9.9 9.9a2.5 2.5 0 0 0 3.5 3.5",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  target: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 1v4M12 19v4M1 12h4M19 12h4",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.01",
  fileMissing: "M14 3H6v18h12V7l-4-4zM14 3v4h4M10 12l4 4M14 12l-4 4",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
