/**
 * Hand-drawn icon set. 16px grid, 1.5 stroke, square caps softened —
 * deliberately not a stock icon font, so the product has its own hand.
 */
type P = { size?: number; className?: string };

const S = ({ size = 16, className, children }: P & { children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const Helix = ({ size = 20, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Two bowed strands rather than two crossing lines — at 15px an X reads as an X. */}
    <path d="M8 3.5c7 3 7 14 0 17M16 3.5c-7 3-7 14 0 17" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    <path d="M9.6 8.2h4.8M9.6 15.8h4.8" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" opacity={0.5} />
  </svg>
);

export const Plus = (p: P) => <S {...p}><path d="M8 3.2v9.6M3.2 8h9.6" /></S>;
export const Send = (p: P) => <S {...p}><path d="M2.5 8h10M8.5 4l4 4-4 4" /></S>;
export const Stop = (p: P) => <S {...p}><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" /></S>;
export const Chevron = (p: P) => <S {...p}><path d="M6 3.5 10.5 8 6 12.5" /></S>;
export const ChevronDown = (p: P) => <S {...p}><path d="M3.5 6 8 10.5 12.5 6" /></S>;
export const File = (p: P) => <S {...p}><path d="M9 1.8H4.5A1.2 1.2 0 0 0 3.3 3v10a1.2 1.2 0 0 0 1.2 1.2h7a1.2 1.2 0 0 0 1.2-1.2V5.4z" /><path d="M9 1.8v3.6h3.7" /></S>;
export const Folder = (p: P) => <S {...p}><path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3l1.4 1.6h5.6A1.2 1.2 0 0 1 14.2 5.8v6.4a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2z" /></S>;
export const Terminal = (p: P) => <S {...p}><path d="M3.5 5 6.5 8l-3 3M8.5 11.2h4" /></S>;
export const Search = (p: P) => <S {...p}><circle cx="7.2" cy="7.2" r="4.2" /><path d="m10.4 10.4 3 3" /></S>;
export const Sliders = (p: P) => <S {...p}><path d="M2.5 5.5h11M2.5 10.5h11" /><circle cx="6" cy="5.5" r="1.6" fill="var(--paper)" /><circle cx="10.5" cy="10.5" r="1.6" fill="var(--paper)" /></S>;
export const Brain = (p: P) => <S {...p}><path d="M8 3.2c-1.6-1.2-4 0-4 2 0 .5-.8.8-.8 1.8 0 .8.6 1.2.6 1.8 0 1.8 1.6 3 3.2 2.6" /><path d="M8 3.2c1.6-1.2 4 0 4 2 0 .5.8.8.8 1.8 0 .8-.6 1.2-.6 1.8 0 1.8-1.6 3-3.2 2.6" /><path d="M8 3.2v10" /></S>;
export const Check = (p: P) => <S {...p}><path d="m3.2 8.4 3 3 6.6-6.8" /></S>;
export const X = (p: P) => <S {...p}><path d="m4 4 8 8M12 4l-8 8" /></S>;
export const Alert = (p: P) => <S {...p}><path d="M8 5.5v3.2M8 11.2h.01" /><path d="M6.9 2.6 1.9 11.4a1.2 1.2 0 0 0 1.1 1.8h10a1.2 1.2 0 0 0 1-1.8L9.1 2.6a1.3 1.3 0 0 0-2.2 0Z" /></S>;
export const Diff = (p: P) => <S {...p}><path d="M4.5 2.5v11M2.6 5.5h3.8M11.5 13.5v-11M9.6 10.5h3.8" /></S>;
export const Eye = (p: P) => <S {...p}><path d="M1.5 8S3.9 3.8 8 3.8 14.5 8 14.5 8 12.1 12.2 8 12.2 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="1.8" /></S>;
export const List = (p: P) => <S {...p}><path d="M5.5 4.5h8M5.5 8h8M5.5 11.5h8M2.6 4.5h.01M2.6 8h.01M2.6 11.5h.01" /></S>;
export const Trash = (p: P) => <S {...p}><path d="M2.8 4.3h10.4M6 4.3V3a.9.9 0 0 1 .9-.9h2.2a.9.9 0 0 1 .9.9v1.3M12 4.3l-.5 8.3a1 1 0 0 1-1 .9H5.5a1 1 0 0 1-1-.9L4 4.3" /></S>;
export const Refresh = (p: P) => <S {...p}><path d="M13.2 6.6A5.4 5.4 0 0 0 3.4 5M2.8 9.4a5.4 5.4 0 0 0 9.8 1.6" /><path d="M13.2 2.8v3.8h-3.8M2.8 13.2V9.4h3.8" /></S>;
export const Copy = (p: P) => <S {...p}><rect x="5.5" y="5.5" width="8" height="8" rx="1.3" /><path d="M10.5 3.2A1.2 1.2 0 0 0 9.3 2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6A1.2 1.2 0 0 0 3.7 10" /></S>;
export const Sparkline = (p: P) => <S {...p}><path d="M2 11.5 5.2 6.8l2.6 2.4L13.8 3" /></S>;
export const Globe = (p: P) => <S {...p}><circle cx="8" cy="8" r="5.6" /><path d="M2.6 8h10.8M8 2.4c1.5 1.6 2.3 3.6 2.3 5.6S9.5 12 8 13.6C6.5 12 5.7 10 5.7 8s.8-4 2.3-5.6Z" /></S>;
export const Mic = (p: P) => <S {...p}><rect x="6" y="1.8" width="4" height="7.6" rx="2" /><path d="M3.6 7.6a4.4 4.4 0 0 0 8.8 0M8 12v2.2" /></S>;
export const MicOff = (p: P) => <S {...p}><path d="M6 3.6a2 2 0 0 1 4 0v3.2M10 9.4a2 2 0 0 1-4-1.4" /><path d="M3.6 7.6a4.4 4.4 0 0 0 6.6 3.8M12.4 7.6v.4M8 12.4v1.8" /><path d="m2.6 2.6 10.8 10.8" /></S>;
export const Phone = (p: P) => <S {...p}><path d="M3 3.4h2.6l1.1 2.8-1.5 1a7.4 7.4 0 0 0 3.6 3.6l1-1.5 2.8 1.1V13a1.2 1.2 0 0 1-1.3 1.2A10.8 10.8 0 0 1 1.8 4.7 1.2 1.2 0 0 1 3 3.4Z" /></S>;
export const PhoneOff = (p: P) => <S {...p}><path d="M9.4 6.2 12.4 4l1.3 2.4-1.6 1.1M2.3 5.2 4.9 3.7 6.2 6l-1.6 1.1a7.4 7.4 0 0 0 3 3.1" /><path d="m2.4 13.6 11-11" /></S>;
export const Gauge = (p: P) => <S {...p}><path d="M2.4 11.6a6 6 0 1 1 11.2 0" /><path d="M8 8.6 10.8 6" /><circle cx="8" cy="11.6" r="0.9" fill="currentColor" /></S>;
export const Plug = (p: P) => <S {...p}><path d="M6 1.8v3.4M10 1.8v3.4M4.4 5.2h7.2v2.4a3.6 3.6 0 0 1-7.2 0z" /><path d="M8 11.2v3" /></S>;
export const Git = (p: P) => <S {...p}><circle cx="4.4" cy="3.6" r="1.7" /><circle cx="4.4" cy="12.4" r="1.7" /><circle cx="11.6" cy="6.6" r="1.7" /><path d="M4.4 5.3v5.4M9.9 7.6a4 4 0 0 1-4 3.1" /></S>;
export const Book = (p: P) => <S {...p}><path d="M2.6 3.2A1.2 1.2 0 0 1 3.8 2H8v11.4H3.8a1.2 1.2 0 0 1-1.2-1.2z" /><path d="M13.4 3.2A1.2 1.2 0 0 0 12.2 2H8v11.4h4.2a1.2 1.2 0 0 0 1.2-1.2z" /></S>;
export const Map = (p: P) => <S {...p}><path d="M1.8 3.8 5.8 2.4v9.8L1.8 13.6zM5.8 2.4l4.4 1.6v9.8L5.8 12.2zM10.2 4l4-1.6v9.8l-4 1.6z" /></S>;
export const Image = (p: P) => <S {...p}><rect x="2" y="3" width="12" height="10" rx="1.6" /><circle cx="5.8" cy="6.4" r="1.1" /><path d="m3 11.4 3.4-3 2.4 2 2-1.8 2.2 2" /></S>;
export const PanelLeft = (p: P) => <S {...p}><rect x="2" y="2.6" width="12" height="10.8" rx="1.6" /><path d="M6.2 2.6v10.8" /></S>;
export const PanelRight = (p: P) => <S {...p}><rect x="2" y="2.6" width="12" height="10.8" rx="1.6" /><path d="M9.8 2.6v10.8" /></S>;
export const Wrench = (p: P) => <S {...p}><path d="M9.9 3.1a3.2 3.2 0 0 0 4 4.2l-6 6a1.7 1.7 0 0 1-2.4-2.4l6-6a3.2 3.2 0 0 0-1.6-1.8Z" /></S>;
