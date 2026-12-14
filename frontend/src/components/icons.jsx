// Bộ icon nội bộ (SVG inline, stroke 1.6, 24×24) — không phụ thuộc thư viện ngoài.
// Mọi icon kế thừa `currentColor` để ăn theo trạng thái của nút/mục điều hướng.
const PATHS = {
  overview: ['M4 13a8 8 0 0 1 16 0', 'M12 13l4-3.5', 'M4 19h16', 'M7 17a5 5 0 0 1 10 0'],
  sales: ['M3 17l5-5 3.5 3.5L21 6', 'M21 6v5h-5'],
  marketing: ['M4 10v4a1 1 0 0 0 1 1h2l6 4V5L7 9H5a1 1 0 0 0-1 1z', 'M17 9a4 4 0 0 1 0 6'],
  cskh: ['M4 13a8 8 0 0 1 16 0', 'M4 13v3a2 2 0 0 0 2 2h1v-6H5a1 1 0 0 0-1 1z', 'M20 13v3a2 2 0 0 1-2 2h-1v-6h2a1 1 0 0 1 1 1z', 'M12 20h3'],
  ops: ['M3 8l9-4 9 4-9 4-9-4z', 'M3 8v8l9 4 9-4V8', 'M12 12v8'],
  finance: ['M3 8h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8z', 'M3 8l2-4h14l2 4', 'M16 13.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z'],
  product: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z', 'M12 12l8-4.5', 'M12 12v9', 'M12 12L4 7.5'],
  qa: ['M12 3l7 3v5.5c0 4.3-2.9 7.6-7 9.5-4.1-1.9-7-5.2-7-9.5V6l7-3z', 'M9 12l2 2 4-4'],
  approvals: ['M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z', 'M8 6H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-2', 'M9 13l2 2 4-4'],
  hr: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 11.5a3 3 0 1 0 0-6', 'M17.5 20a5.5 5.5 0 0 0-2-4.3'],
  it: ['M4 5h16v5H4z', 'M4 14h16v5H4z', 'M7.5 7.5h.01', 'M7.5 16.5h.01'],
  legal: ['M12 4v16', 'M6 20h12', 'M7 7l-3 6h6L7 7z', 'M17 7l-3 6h6l-3-6z', 'M4 7h16'],
  search: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5L20 20'],
  bell: ['M18 15V10a6 6 0 1 0-12 0v5l-1.5 2.5h15L18 15z', 'M10 20a2 2 0 0 0 4 0'],
  logout: ['M15 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3', 'M10 8l-4 4 4 4', 'M6 12h9'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  refresh: ['M20 12a8 8 0 1 1-2.4-5.7', 'M20 4v4.5h-4.5'],
  plus: ['M12 5v14', 'M5 12h14'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronRight: ['M9 6l6 6-6 6'],
  arrowRight: ['M4 12h15', 'M13 6l6 6-6 6'],
  arrowUp: ['M12 19V5', 'M6 11l6-6 6 6'],
  arrowDown: ['M12 5v14', 'M6 13l6 6 6-6'],
  alert: ['M12 4l9 16H3l9-16z', 'M12 10v4', 'M12 17h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
  check: ['M5 13l4 4L19 7'],
  filter: ['M4 6h16', 'M7 12h10', 'M10 18h4'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  spark: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z'],
  // Nhom nguoi: dung cho "phong ban da hoi" va "AI workforce".
  team: ['M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M3 20a6 6 0 0 1 12 0', 'M16 8.5a2.5 2.5 0 1 0 0-5', 'M17 20a5 5 0 0 0-1.5-3.6', 'M18.5 12a2.5 2.5 0 0 1 2.5 2.5'],
  building: ['M4 21V6l7-3v18', 'M11 21h9V10l-9-4', 'M7 9h.01', 'M7 13h.01', 'M7 17h.01', 'M15 12h.01', 'M15 16h.01'],
  shield: ['M12 3l7 3v5.5c0 4.3-2.9 7.6-7 9.5-4.1-1.9-7-5.2-7-9.5V6l7-3z'],
  chart: ['M4 20V9', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  database: ['M12 8c4.4 0 8-1.1 8-2.5S16.4 3 12 3 4 4.1 4 5.5 7.6 8 12 8z', 'M20 5.5v13c0 1.4-3.6 2.5-8 2.5s-8-1.1-8-2.5v-13', 'M20 12c0 1.4-3.6 2.5-8 2.5S4 13.4 4 12'],
  lock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 0 1 6 0v3'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21a8 8 0 0 1 16 0'],
  sidebar: ['M4 5h16v14H4z', 'M9.5 5v14'],
  external: ['M14 4h6v6', 'M20 4l-8 8', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
};

export function Icon({ name, size = 18, strokeWidth = 1.6, className = '', ...rest }) {
  const paths = PATHS[name] || PATHS.info;
  return (
    <svg
      viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false"
      className={'icon' + (className ? ' ' + className : '')}
      fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      {...rest}
    >
      {paths.map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}

export const NAV_ICON = {
  ceo: 'overview', sales: 'sales', marketing: 'marketing', cskh: 'cskh', ops: 'ops',
  finance: 'finance', product: 'product', qa: 'qa', approvals: 'approvals',
  hr: 'hr', it: 'it', legal: 'legal',
  // AI Control Tower: trung tam dieu hanh AI.
  ai: 'spark', role: 'overview', notifications: 'bell',
};
