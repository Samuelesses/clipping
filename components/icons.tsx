const paths = {
  streams: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M10.5 9.2v5.6l4.6-2.8z" /></>,
  clips: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M3 7v10M21 7v10" /></>,
  posting: <><path d="M12 20V5M5.5 11 12 4.5l6.5 6.5" /></>,
  settings: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.6" /><circle cx="8" cy="17" r="2.6" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  cross: <path d="M6 6l12 12M18 6 6 18" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  undo: <path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
