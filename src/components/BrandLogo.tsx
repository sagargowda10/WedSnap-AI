export function BrandLogo({ inverted = false }: { inverted?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <svg
        width="32"
        height="32"
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          width="36"
          height="36"
          rx="10"
          fill={inverted ? '#FFFFFF' : '#4B20A5'}
        />
        <path
          d="M11 13.5C11 12.3954 11.8954 11.5 13 11.5H15L16.3 9.8C16.6789 9.3046 17.2662 9 17.8898 9H20.1102C20.7338 9 21.3211 9.3046 21.7 9.8L23 11.5H25C26.1046 11.5 27 12.3954 27 13.5V23.5C27 24.6046 26.1046 25.5 25 25.5H13C11.8954 25.5 11 24.6046 11 23.5V13.5Z"
          fill={inverted ? '#4B20A5' : '#FFFFFF'}
          opacity="0.18"
        />
        <rect
          x="8"
          y="11"
          width="20"
          height="15"
          rx="4"
          stroke={inverted ? '#4B20A5' : '#FFFFFF'}
          strokeWidth="2.2"
        />
        <circle
          cx="18"
          cy="18.5"
          r="4.2"
          stroke={inverted ? '#4B20A5' : '#FFFFFF'}
          strokeWidth="2.2"
        />
        <circle cx="24" cy="14.5" r="1.2" fill={inverted ? '#4B20A5' : '#E9DFFF'} />
      </svg>
      <span
        className={`font-display text-lg font-bold tracking-tight ${
          inverted ? 'text-white' : 'text-[#240E56]'
        }`}
      >
        WedSnap AI
      </span>
    </span>
  );
}
