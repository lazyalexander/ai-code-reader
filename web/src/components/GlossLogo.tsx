export function GlossLogo({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <defs>
        <linearGradient id="glossBg" x1="10" y1="10" x2="110" y2="110" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#182039" />
          <stop offset="100%" stopColor="#0B0E17" />
        </linearGradient>
        <linearGradient id="glossArc" x1="24" y1="24" x2="92" y2="94" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7AA2F7" />
          <stop offset="100%" stopColor="#73DACA" />
        </linearGradient>
        <linearGradient id="glossBar" x1="58" y1="58" x2="92" y2="71" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#BB9AF7" />
          <stop offset="100%" stopColor="#7AA2F7" />
        </linearGradient>
      </defs>
      <rect
        x="6"
        y="6"
        width="108"
        height="108"
        rx="26"
        fill="url(#glossBg)"
        stroke="rgba(122,162,247,0.34)"
        strokeWidth="2"
      />
      <circle cx="60" cy="60" r="34" stroke="rgba(255,255,255,0.065)" strokeWidth="14" />
      <path
        d="M84 37A32 32 0 1 0 90 67H62"
        stroke="url(#glossArc)"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="58" y="58" width="34" height="13" rx="6.5" fill="url(#glossBar)" />
      <circle cx="88" cy="36" r="5.2" fill="#73DACA" />
    </svg>
  );
}
