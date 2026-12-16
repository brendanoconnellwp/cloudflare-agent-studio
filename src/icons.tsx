import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function make(paths: ReactNode) {
  return function Icon({ size = 16, ...rest }: IconProps) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
        {paths}
      </svg>
    );
  };
}

export const IconAgents = make(<><rect x="4" y="7" width="16" height="12" rx="3" /><path d="M12 7V4" /><circle cx="12" cy="3.5" r="0.5" /><path d="M9 12v1.5M15 12v1.5" /><path d="M2 12v3M22 12v3" /></>);
export const IconTools = make(<><path d="M14.7 6.3a4 4 0 0 0-5.4 5.3L3.6 17.3a1.5 1.5 0 0 0 2.1 2.1l5.7-5.7a4 4 0 0 0 5.3-5.4l-2.6 2.6-2.1-.5-.5-2.1z" /></>);
export const IconPlug = make(<><path d="M9 2v5M15 2v5" /><path d="M6 7h12v4a6 6 0 0 1-12 0z" /><path d="M12 17v5" /></>);
export const IconKey = make(<><circle cx="8" cy="15" r="4" /><path d="m10.8 12.2 8.7-8.7M17 6l2.5 2.5M14.5 8.5 16.5 10.5" /></>);
export const IconSun = make(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>);
export const IconMoon = make(<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />);
export const IconPlus = make(<path d="M12 5v14M5 12h14" />);
export const IconSearch = make(<><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>);
export const IconGlobe = make(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>);
export const IconLink = make(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>);
export const IconTerminal = make(<><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="m7 9 3 3-3 3M13 15h4" /></>);
export const IconBook = make(<><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" /></>);
export const IconSend = make(<><path d="M12 19V5M6 11l6-6 6 6" /></>);
export const IconStop = make(<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />);
export const IconRefresh = make(<><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></>);
export const IconTrash = make(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></>);
export const IconChevron = make(<path d="m9 6 6 6-6 6" />);
export const IconPanel = make(<><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M15 4v16" /></>);
export const IconCheck = make(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const IconX = make(<path d="M6 6l12 12M18 6 6 18" />);
export const IconUpload = make(<><path d="M12 15V4M7 9l5-5 5 5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const IconFile = make(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>);
export const IconFn = make(<><path d="M15 4h-1.5a2.5 2.5 0 0 0-2.5 2.5V18a2.5 2.5 0 0 1-2.5 2.5H7" /><path d="M8 10h7" /></>);
export const IconShield = make(<><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.3 7.5 9.5 4.3-1.2 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>);
export const IconSparkle = make(<path d="M12 3c.6 4.5 2 6 6.5 6.5-4.5.6-6 2-6.5 6.5-.6-4.5-2-6-6.5-6.5C10 8.9 11.4 7.5 12 3zM19 15c.3 2 .9 2.7 3 3-2 .3-2.7.9-3 3-.3-2-.9-2.7-3-3 2-.3 2.7-.9 3-3z" />);
export const IconHistory = make(<><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></>);
export const IconLock = make(<><rect x="4.5" y="10.5" width="15" height="10" rx="2" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></>);

/** Brand mark: an "A" frame with a node, on the accent tile. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="bm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f88a3a" />
          <stop offset="1" stopColor="#c9480c" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#bm)" />
      <path d="M9 22.5 16 9l7 13.5" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="18.5" r="2.1" fill="#fff" />
    </svg>
  );
}
export const IconPlay = make(<path d="M7 5v14l11-7z" fill="currentColor" stroke="none" />);
export const IconClock = make(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>);
export const IconWebhook = make(<><path d="M9 16.5a4 4 0 1 1-3.5-6" /><path d="M12 7.5a4 4 0 1 1 6 3.4" /><path d="M15 17h-6l3-6.5" /><circle cx="18" cy="17" r="2.5" /></>);
export const IconMail = make(<><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></>);
export const IconLayers = make(<><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /></>);
export const IconCopy = make(<><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>);
export const IconDownload = make(<><path d="M12 4v11M7 10l5 5 5-5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const IconActivity = make(<path d="M3 12h4l2.5-6 5 12L17 12h4" />);
export const IconWrench = make(<><path d="M14.7 6.3a4 4 0 0 0-5.4 5.3L3.6 17.3a1.5 1.5 0 0 0 2.1 2.1l5.7-5.7a4 4 0 0 0 5.3-5.4l-2.6 2.6-2.1-.5-.5-2.1z" /></>);
export const IconGauge = make(<><path d="M4.5 18a9 9 0 1 1 15 0" /><path d="m12 13 4-4" /><circle cx="12" cy="13" r="1" /></>);
export const IconCode = make(<><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></>);
