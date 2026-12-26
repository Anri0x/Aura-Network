import type { RobotState } from '../types';

interface NovaRobotProps {
  state: RobotState;
  mouthLevel: number;
  onTap?: () => void;
  ariaLabel?: string;
}

/**
 * Tactile 3D ceramic floating robot arm with satin micro-grain, softbox specular
 * sheen, chamfered joint seam, cool rim bounce, brushed wrist socket, and
 * three pearlescent fingertips catching cyan bounce light.
 */
function RobotArm({
  side,
  glowOpacity,
}: {
  side: 'left' | 'right';
  glowOpacity: number;
}) {
  const clipId = side === 'left' ? 'nova-arm-clip-l' : 'nova-arm-clip-r';
  const bodyGradId = side === 'left' ? 'nova-arm-grad-l' : 'nova-arm-grad-r';
  const sleevePath =
    'M2 0 C11 0, 17 24, 21 63 C21.5 72, 12 77, 0 77 C-12 77, -21 71, -19.5 62 C-16 28, -8 1, 2 0 Z';

  return (
    <g transform={side === 'right' ? 'scale(-1, 1)' : undefined}>
      <defs>
        <clipPath id={clipId}>
          <path d={sleevePath} />
        </clipPath>
      </defs>

      {/* Grounded ambient contact shadow behind arm */}
      <path d={sleevePath} fill="#d7e1ef" filter="url(#nova-soft-shadow)" />

      {/* Clipped multi-layer 3D ceramic sleeve */}
      <g clipPath={`url(#${clipId})`}>
        <rect x="-24" y="-4" width="50" height="86" fill={`url(#${bodyGradId})`} />

        {/* Satin ceramic micro-grain texture overlay */}
        <rect
          x="-24"
          y="-4"
          width="50"
          height="86"
          fill="#8ca0b8"
          filter="url(#nova-ceramic-grain)"
          opacity="0.065"
        />

        {/* Feathered studio softbox key reflection along outer curve */}
        <path
          d="M-3 6 C-9.5 22, -13.5 44, -14.5 61"
          fill="none"
          stroke="rgba(255,253,248,0.92)"
          strokeWidth="6"
          strokeLinecap="round"
          filter="url(#nova-blur-soft)"
        />

        {/* Cool sky bounce light along inner edge facing torso */}
        <path
          d="M10 10 C15 26, 18 46, 18.5 63"
          fill="none"
          stroke="rgba(165,216,255,0.48)"
          strokeWidth="4.5"
          strokeLinecap="round"
          filter="url(#nova-blur-soft)"
        />

        {/* Soft ambient darkening above joint seam */}
        <path
          d="M-19 22 Q0 29 20 23 L20 30 Q0 36 -19 29 Z"
          fill="rgba(125,144,170,0.14)"
        />

        {/* Precision-milled chamfered joint seam (shadow + crisp highlight) */}
        <path
          d="M-18 28.4 Q0 35.4 19 29.4"
          fill="none"
          stroke="rgba(86,104,128,0.52)"
          strokeWidth="1.2"
        />
        <path
          d="M-18 29.8 Q0 36.8 19 30.8"
          fill="none"
          stroke="rgba(255,255,255,0.86)"
          strokeWidth="1.05"
        />

        {/* Subtle anodized cuff bevel shade */}
        <ellipse cx="1" cy="76.5" rx="22" ry="8.5" fill="rgba(96,118,148,0.28)" />
        {/* Faint cyan bounce kissing the bottom lip of the white sleeve */}
        <ellipse
          cx="1"
          cy="74"
          rx="16"
          ry="4.5"
          fill="rgba(73,220,255,0.22)"
          filter="url(#nova-blur-xs)"
          opacity={glowOpacity}
        />
      </g>

      {/* Subtle ceramic Fresnel outer rim */}
      <path
        d={sleevePath}
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth="0.9"
      />

      {/* Recessed dark anodized aluminum wrist socket */}
      <ellipse cx="1" cy="72.4" rx="15.4" ry="5.7" fill="#2b384c" />
      <ellipse cx="1" cy="73" rx="14.2" ry="4.9" fill="url(#nova-socket-dark)" />

      {/* Double-layered cyan LED emitter ring */}
      <ellipse
        cx="1"
        cy="73.3"
        rx="11.2"
        ry="3.6"
        fill="none"
        stroke="#3cd9ff"
        strokeWidth="2.3"
        filter="url(#nova-cyan-glow)"
        opacity={glowOpacity}
      />
      <ellipse
        cx="1"
        cy="73.3"
        rx="11.2"
        ry="3.6"
        fill="none"
        stroke="#e0fbff"
        strokeWidth="0.85"
        opacity={glowOpacity * 0.92}
      />
      <ellipse
        cx="1"
        cy="73.5"
        rx="6.8"
        ry="2"
        fill="#24b3e6"
        opacity={glowOpacity * 0.6}
      />

      {/* Volumetric cyan bounce light onto fingertips */}
      <ellipse
        cx="1"
        cy="79"
        rx="12.5"
        ry="5.8"
        fill="url(#nova-wrist-bounce)"
        opacity={glowOpacity * 0.78}
      />

      {/* Three plump 3D pearlescent fingertips with subtle top cyan rim light */}
      <g filter="url(#nova-finger-shadow)">
        <ellipse
          cx="-8.6"
          cy="82.6"
          rx="3.4"
          ry="6.6"
          transform="rotate(20 -8.6 82.6)"
          fill="url(#nova-finger-grad)"
        />
        <ellipse
          cx="1"
          cy="85.3"
          rx="3.5"
          ry="7.1"
          fill="url(#nova-finger-grad)"
        />
        <ellipse
          cx="10.4"
          cy="82.3"
          rx="3.4"
          ry="6.5"
          transform="rotate(-20 10.4 82.3)"
          fill="url(#nova-finger-grad)"
        />
      </g>
      {/* Tiny top specular glints on each fingertip */}
      <ellipse
        cx="-9.3"
        cy="79.2"
        rx="1.5"
        ry="1.9"
        transform="rotate(20 -9.3 79.2)"
        fill="#d8f7ff"
        opacity={glowOpacity * 0.85}
      />
      <ellipse
        cx="1"
        cy="81.6"
        rx="1.6"
        ry="2.1"
        fill="#d8f7ff"
        opacity={glowOpacity * 0.88}
      />
      <ellipse
        cx="9.8"
        cy="78.9"
        rx="1.5"
        ry="1.9"
        transform="rotate(-20 9.8 78.9)"
        fill="#d8f7ff"
        opacity={glowOpacity * 0.85}
      />
    </g>
  );
}

export function NovaRobot({ state, mouthLevel, onTap, ariaLabel }: NovaRobotProps) {
  const isListening = state === 'listening';
  const isThinking = state === 'thinking';
  const isSpeaking = state === 'speaking';
  const isWaking = state === 'waking';
  const isSleeping = state === 'sleeping';
  const isError = state === 'error';

  const headTilt =
    isThinking ? -6 : isListening ? 1.5 : isError ? -3 : isWaking ? 4 : 0;

  const leftArmAngle = isListening ? 32 : isSpeaking ? 26 : isThinking ? 18 : 23;
  const rightArmAngle = isListening ? -32 : isSpeaking ? -26 : isThinking ? -30 : -23;
  const armLift = isListening ? -6 : isSpeaking ? -2 : 0;
  const wristGlowOpacity = isSleeping ? 0.55 : isListening || isSpeaking || isWaking ? 1 : 0.92;

  const clampedMouth = Math.max(0, Math.min(1, mouthLevel));
  const mouthOpenHeight = 9 + clampedMouth * 22;
  const eyeColor = isError ? '#fbbf24' : '#6ae6ff';
  const eyeCore = isError ? '#fef3c7' : '#f2feff';
  const eyeGlow = isError ? '#f59e0b' : '#26c9ff';

  const mouthBars = [0.58, 0.92, 1.0, 0.9, 0.55].map((weight, idx) => {
    const wave = 0.55 + Math.abs(Math.sin(clampedMouth * Math.PI * 3.1 + idx * 1.1)) * 0.45;
    return Math.max(4, Math.round((6 + clampedMouth * 22) * weight * wave));
  });

  const torsoPath =
    'M180 198 C219 198, 240 225, 240 256 C240 301, 217 346, 180 350 C143 346, 120 301, 120 256 C120 225, 141 198, 180 198 Z';

  const headPath =
    'M180 38 C228 38, 256 54, 261 98 C265 135, 255 170, 224 176 C206 180, 154 180, 136 176 C105 170, 95 135, 99 98 C104 54, 132 38, 180 38 Z';

  const visorBezelPath =
    'M180 56 C217 56, 239 68, 243 102 C246 131, 238 158, 214 162 C199 165, 161 165, 146 162 C122 158, 114 131, 117 102 C121 68, 143 56, 180 56 Z';

  const visorGlassPath =
    'M180 61 C213 61, 233 72, 237 103 C239 128, 232 152, 211 156 C197 159, 163 159, 149 156 C128 152, 121 128, 123 103 C127 72, 147 61, 180 61 Z';

  return (
    <div className="nova-robot-frame relative flex items-center justify-center select-none">
      {/* Subtle studio ambient aura behind visor */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[34%] h-40 w-52 -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity duration-500"
        style={{
          background: isError
            ? 'radial-gradient(circle, rgba(251,191,36,0.18) 0%, rgba(251,191,36,0) 72%)'
            : 'radial-gradient(circle, rgba(56,189,248,0.18) 0%, rgba(56,189,248,0) 72%)',
          opacity: isListening ? 0.9 : isSpeaking || isWaking ? 0.65 : 0.35,
        }}
      />

      <button
        type="button"
        onClick={onTap}
        aria-label={ariaLabel || 'Interact with Nova'}
        className={`relative z-10 h-full w-full cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent active:scale-[0.98] transition-transform duration-150 ${
          isWaking ? 'anim-wake-glide' : ''
        }`}
      >
        <svg
          viewBox="0 0 360 390"
          className="h-full w-full overflow-visible"
          role="img"
          aria-hidden="true"
        >
          <defs>
            {/* Ultra-fine bead-blasted satin ceramic micro-grain */}
            <filter id="nova-ceramic-grain" x="0%" y="0%" width="100%" height="100%">
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.92"
                numOctaves="2"
                seed="7"
                result="noise"
              />
              <feColorMatrix
                type="matrix"
                values="0 0 0 0 0.55  0 0 0 0 0.62  0 0 0 0 0.72  0 0 0 0.65 0"
                in="noise"
              />
            </filter>

            {/* Horizontal anisotropic brushed aluminum pattern */}
            <pattern
              id="nova-brushed-metal"
              width="60"
              height="6"
              patternUnits="userSpaceOnUse"
            >
              <line x1="0" y1="0.8" x2="60" y2="0.8" stroke="rgba(255,255,255,0.28)" strokeWidth="0.6" />
              <line x1="0" y1="2.2" x2="60" y2="2.2" stroke="rgba(60,76,98,0.16)" strokeWidth="0.5" />
              <line x1="0" y1="3.6" x2="60" y2="3.6" stroke="rgba(255,255,255,0.22)" strokeWidth="0.5" />
              <line x1="0" y1="5.0" x2="60" y2="5.0" stroke="rgba(60,76,98,0.14)" strokeWidth="0.6" />
            </pattern>

            {/* Subtle OLED micro-grid pattern for visor face depth */}
            <pattern
              id="nova-oled-grid"
              width="4"
              height="4"
              patternUnits="userSpaceOnUse"
            >
              <line x1="0" y1="0" x2="4" y2="0" stroke="rgba(120,210,255,0.06)" strokeWidth="0.6" />
              <line x1="0" y1="0" x2="0" y2="4" stroke="rgba(120,210,255,0.04)" strokeWidth="0.5" />
            </pattern>

            {/* Soft blur utilities for volumetric highlights */}
            <filter id="nova-blur-soft" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="4.2" />
            </filter>
            <filter id="nova-blur-xs" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="2.2" />
            </filter>

            {/* Rich multi-stop pearlescent ceramic gradients */}
            <radialGradient id="nova-head-grad" cx="42%" cy="16%" r="78%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="40%" stopColor="#f8fafe" />
              <stop offset="68%" stopColor="#e6ecf5" />
              <stop offset="88%" stopColor="#cfd9e8" />
              <stop offset="100%" stopColor="#b7c6db" />
            </radialGradient>

            <radialGradient id="nova-torso-top" cx="44%" cy="24%" r="76%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="46%" stopColor="#f4f8fc" />
              <stop offset="78%" stopColor="#d7e1ee" />
              <stop offset="100%" stopColor="#b6c6da" />
            </radialGradient>

            <radialGradient id="nova-torso-bot" cx="42%" cy="32%" r="76%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="42%" stopColor="#f4f7fc" />
              <stop offset="74%" stopColor="#d7e1ee" />
              <stop offset="92%" stopColor="#bccae0" />
              <stop offset="100%" stopColor="#a7b8cf" />
            </radialGradient>

            {/* Realistic curved chrome band reflection */}
            <linearGradient id="nova-chrome-band" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#657389" />
              <stop offset="14%" stopColor="#aebbc9" />
              <stop offset="28%" stopColor="#e8eff7" />
              <stop offset="42%" stopColor="#ffffff" />
              <stop offset="56%" stopColor="#8998ad" />
              <stop offset="72%" stopColor="#cbd5e4" />
              <stop offset="88%" stopColor="#edf3fa" />
              <stop offset="100%" stopColor="#647287" />
            </linearGradient>

            {/* Anodized titanium collar inside thruster bay */}
            <linearGradient id="nova-titanium-base" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#7a899e" />
              <stop offset="25%" stopColor="#c9d4e2" />
              <stop offset="50%" stopColor="#edf3fa" />
              <stop offset="75%" stopColor="#b4c2d4" />
              <stop offset="100%" stopColor="#718096" />
            </linearGradient>

            <linearGradient id="nova-arm-grad-l" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#c0cde0" />
              <stop offset="28%" stopColor="#ffffff" />
              <stop offset="68%" stopColor="#edf2f9" />
              <stop offset="100%" stopColor="#b5c4d8" />
            </linearGradient>

            <linearGradient id="nova-arm-grad-r" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#c0cde0" />
              <stop offset="28%" stopColor="#ffffff" />
              <stop offset="68%" stopColor="#edf2f9" />
              <stop offset="100%" stopColor="#b5c4d8" />
            </linearGradient>

            <radialGradient id="nova-socket-dark" cx="50%" cy="35%" r="65%">
              <stop offset="0%" stopColor="#09111f" />
              <stop offset="70%" stopColor="#162235" />
              <stop offset="100%" stopColor="#26364d" />
            </radialGradient>

            <radialGradient id="nova-finger-grad" cx="38%" cy="22%" r="76%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="52%" stopColor="#e8eef6" />
              <stop offset="85%" stopColor="#c8d4e5" />
              <stop offset="100%" stopColor="#a7b7cc" />
            </radialGradient>

            {/* Glossy deep sapphire-obsidian visor glass */}
            <radialGradient id="nova-visor-bg" cx="50%" cy="38%" r="72%">
              <stop offset="0%" stopColor="#0f1b2e" />
              <stop offset="48%" stopColor="#070d18" />
              <stop offset="85%" stopColor="#04070d" />
              <stop offset="100%" stopColor="#020408" />
            </radialGradient>

            {/* Inner vignette shadowing bezel depth */}
            <radialGradient id="nova-visor-vignette" cx="50%" cy="50%" r="66%">
              <stop offset="58%" stopColor="rgba(0,0,0,0)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0.62)" />
            </radialGradient>

            <linearGradient id="nova-bezel-grad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#2e3b50" />
              <stop offset="42%" stopColor="#1a2434" />
              <stop offset="100%" stopColor="#0f1724" />
            </linearGradient>

            <linearGradient id="nova-visor-sheen" x1="12%" y1="0%" x2="66%" y2="82%">
              <stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
              <stop offset="30%" stopColor="rgba(255,255,255,0.06)" />
              <stop offset="60%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>

            <radialGradient id="nova-thruster-pool" cx="50%" cy="22%" r="62%">
              <stop offset="0%" stopColor="rgba(96,222,255,0.72)" />
              <stop offset="46%" stopColor="rgba(56,189,248,0.24)" />
              <stop offset="100%" stopColor="rgba(56,189,248,0)" />
            </radialGradient>

            <radialGradient id="nova-wrist-bounce" cx="50%" cy="15%" r="70%">
              <stop offset="0%" stopColor="rgba(86,224,255,0.72)" />
              <stop offset="100%" stopColor="rgba(86,224,255,0)" />
            </radialGradient>

            <filter id="nova-cyan-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="3.6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            <filter id="nova-soft-shadow" x="-30%" y="-25%" width="160%" height="160%">
              <feDropShadow dx="0" dy="8" stdDeviation="8" floodColor="#50739c" floodOpacity="0.2" />
            </filter>

            <filter id="nova-finger-shadow" x="-40%" y="-40%" width="180%" height="180%">
              <feDropShadow dx="0" dy="2.5" stdDeviation="1.8" floodColor="#4f6d94" floodOpacity="0.24" />
            </filter>

            <clipPath id="nova-torso-clip">
              <path d={torsoPath} />
            </clipPath>

            <clipPath id="nova-head-clip">
              <path d={headPath} />
            </clipPath>

            <clipPath id="nova-visor-clip">
              <path d={visorGlassPath} />
            </clipPath>
          </defs>

          {/* Left floating symmetrical arm */}
          <g className="anim-float-arm-l">
            <g
              transform={`translate(107, ${224 + armLift})`}
              style={{ transition: 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1)' }}
            >
              <g
                style={{
                  transform: `rotate(${leftArmAngle}deg)`,
                  transformOrigin: '0px 0px',
                  transition: 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
              >
                <RobotArm side="left" glowOpacity={wristGlowOpacity} />
              </g>
            </g>
          </g>

          {/* Right floating symmetrical arm */}
          <g className="anim-float-arm-r">
            <g
              transform={`translate(253, ${224 + armLift})`}
              style={{ transition: 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1)' }}
            >
              <g
                className={isWaking ? 'anim-wave-arm' : ''}
                style={
                  isWaking
                    ? { transformOrigin: '0px 0px' }
                    : {
                        transform: `rotate(${rightArmAngle}deg)`,
                        transformOrigin: '0px 0px',
                        transition: 'transform 380ms cubic-bezier(0.16, 1, 0.3, 1)',
                      }
                }
              >
                <RobotArm side="right" glowOpacity={wristGlowOpacity} />
              </g>
            </g>
          </g>

          {/* Torso floating egg-pod with ceramic grain, brushed chrome belt & AO */}
          <g className="anim-float-body">
            {/* Soft cyan volumetric pool resting under base */}
            <ellipse
              cx="180"
              cy="352"
              rx="30"
              ry="12"
              fill="url(#nova-thruster-pool)"
              className="anim-thruster"
              style={{ opacity: isSleeping ? 0.3 : isListening || isSpeaking ? 0.96 : 0.76 }}
            />

            <path d={torsoPath} fill="#dde6f2" filter="url(#nova-soft-shadow)" />

            <g clipPath="url(#nova-torso-clip)">
              {/* Lower rounded egg ceramic shell */}
              <rect x="116" y="246" width="128" height="110" fill="url(#nova-torso-bot)" />

              {/* Upper glossy spherical dome */}
              <rect x="116" y="194" width="128" height="54" fill="url(#nova-torso-top)" />

              {/* Tactile satin ceramic micro-grain across entire torso */}
              <rect
                x="116"
                y="194"
                width="128"
                height="162"
                fill="#8ca0b8"
                filter="url(#nova-ceramic-grain)"
                opacity="0.06"
              />

              {/* Cool sky-blue bounce illumination curving along lower-left and lower-right */}
              <path
                d="M126 268 C126 306, 146 336, 180 342 C214 336, 234 306, 234 268"
                fill="none"
                stroke="rgba(162,212,255,0.44)"
                strokeWidth="8"
                filter="url(#nova-blur-soft)"
              />

              {/* Soft overhead softbox reflection on chest dome */}
              <ellipse
                cx="168"
                cy="213"
                rx="32"
                ry="11"
                fill="rgba(255,254,250,0.92)"
                filter="url(#nova-blur-soft)"
              />
              {/* Crisp curved highlight dot on left side of lower belly */}
              <ellipse
                cx="154"
                cy="279"
                rx="16"
                ry="28"
                transform="rotate(-10 154 279)"
                fill="rgba(255,255,255,0.52)"
                filter="url(#nova-blur-soft)"
              />

              {/* Ambient occlusion shadow cast beneath floating head onto upper chest */}
              <ellipse
                cx="180"
                cy="201"
                rx="38"
                ry="8"
                fill="rgba(82,108,144,0.22)"
                filter="url(#nova-blur-soft)"
              />

              {/* Precision-milled left side access hatch chamfer */}
              <path
                d="M135 280 C134 296, 140 310, 147 318"
                fill="none"
                stroke="rgba(88,106,130,0.48)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <path
                d="M136.6 280 C135.6 296, 141.6 310, 148.6 318"
                fill="none"
                stroke="rgba(255,255,255,0.82)"
                strokeWidth="1.05"
                strokeLinecap="round"
              />

              {/* Ambient shadow immediately under the brushed chrome belt */}
              <path
                d="M114 250 Q180 255.5 246 250 L246 257 Q180 262.5 114 257 Z"
                fill="rgba(76,94,120,0.16)"
                filter="url(#nova-blur-xs)"
              />

              {/* Brushed anodized chrome equator belt */}
              <path
                d="M114 242 Q180 247.5 246 242 L246 250.5 Q180 256 114 250.5 Z"
                fill="url(#nova-chrome-band)"
              />
              {/* Horizontal brushed hairline micro-streaks */}
              <path
                d="M114 242 Q180 247.5 246 242 L246 250.5 Q180 256 114 250.5 Z"
                fill="url(#nova-brushed-metal)"
              />
              <path
                d="M114 242 Q180 247.5 246 242"
                fill="none"
                stroke="rgba(74,90,114,0.52)"
                strokeWidth="1.05"
              />
              <path
                d="M114 250.5 Q180 256 246 250.5"
                fill="none"
                stroke="rgba(255,255,255,0.82)"
                strokeWidth="1.0"
              />

              {/* Recessed brushed titanium thruster collar tucked cleanly inside egg */}
              <path
                d="M136 333 Q180 342 224 333 L226 356 L134 356 Z"
                fill="url(#nova-titanium-base)"
              />
              <path
                d="M136 333 Q180 342 224 333 L226 356 L134 356 Z"
                fill="url(#nova-brushed-metal)"
                opacity="0.7"
              />
              <path
                d="M138 334 Q180 342.5 222 334"
                fill="none"
                stroke="rgba(72,88,110,0.55)"
                strokeWidth="1.25"
              />
              <path
                d="M142 337.5 Q180 346 218 337.5 L218 355 L142 355 Z"
                fill="#cfdae8"
              />

              {/* Subtle cyan diffuser reflection illuminating inner thruster bay */}
              <ellipse
                cx="180"
                cy="345.5"
                rx="26"
                ry="6"
                fill="rgba(73,220,255,0.34)"
                filter="url(#nova-blur-xs)"
                className="anim-thruster"
              />

              {/* Three recessed glowing cyan emitter lenses */}
              <g className="anim-thruster" style={{ opacity: isSleeping ? 0.45 : 1 }}>
                <ellipse
                  cx="162"
                  cy="344"
                  rx="6"
                  ry="2.6"
                  fill="#43d2ff"
                  filter="url(#nova-cyan-glow)"
                />
                <ellipse cx="162" cy="344" rx="3.4" ry="1.2" fill="#e6fbff" />
                <ellipse
                  cx="180"
                  cy="346.5"
                  rx="8.6"
                  ry="3.1"
                  fill="#6ee6ff"
                  filter="url(#nova-cyan-glow)"
                />
                <ellipse cx="180" cy="346.5" rx="4.8" ry="1.4" fill="#f2feff" />
                <ellipse
                  cx="198"
                  cy="344"
                  rx="6"
                  ry="2.6"
                  fill="#43d2ff"
                  filter="url(#nova-cyan-glow)"
                />
                <ellipse cx="198" cy="344" rx="3.4" ry="1.2" fill="#e6fbff" />
              </g>
            </g>

            {/* Subtle ceramic Fresnel outer edge rim */}
            <path
              d={torsoPath}
              fill="none"
              stroke="rgba(255,255,255,0.68)"
              strokeWidth="0.95"
            />
          </g>

          {/* Rounded squircle ceramic helmet head & deep sapphire visor */}
          <g className="anim-float-head">
            <g
              style={{
                transform: `rotate(${headTilt}deg)`,
                transformOrigin: '180px 116px',
                transition: 'transform 420ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              {/* Soft outer ceramic shadow */}
              <path d={headPath} fill="#dce5f2" filter="url(#nova-soft-shadow)" />

              <g clipPath="url(#nova-head-clip)">
                <rect x="86" y="34" width="188" height="154" fill="url(#nova-head-grad)" />

                {/* Satin bead-blasted ceramic micro-grain */}
                <rect
                  x="86"
                  y="34"
                  width="188"
                  height="154"
                  fill="#8ca0b8"
                  filter="url(#nova-ceramic-grain)"
                  opacity="0.062"
                />

                {/* Feathered softbox crown highlight */}
                <ellipse
                  cx="176"
                  cy="47"
                  rx="54"
                  ry="10"
                  fill="rgba(255,254,250,0.95)"
                  filter="url(#nova-blur-soft)"
                />

                {/* Cool sky bounce light curving along bottom jaw */}
                <path
                  d="M108 156 Q180 180 252 156"
                  fill="none"
                  stroke="rgba(164,214,255,0.42)"
                  strokeWidth="8"
                  filter="url(#nova-blur-soft)"
                />

                {/* Subtle lower jaw ambient occlusion depth */}
                <path
                  d="M96 158 Q180 184 264 158 L266 190 L94 190 Z"
                  fill="rgba(130,150,178,0.22)"
                />

                {/* Precision-milled flush side seam grooves (shadow + crisp edge highlight) */}
                <line x1="95" y1="110.6" x2="120" y2="110.6" stroke="rgba(86,104,128,0.42)" strokeWidth="1.2" />
                <line x1="95" y1="111.8" x2="120" y2="111.8" stroke="rgba(255,255,255,0.78)" strokeWidth="0.95" />
                <line x1="240" y1="110.6" x2="265" y2="110.6" stroke="rgba(86,104,128,0.42)" strokeWidth="1.2" />
                <line x1="240" y1="111.8" x2="265" y2="111.8" stroke="rgba(255,255,255,0.78)" strokeWidth="0.95" />
                <line x1="111" y1="90" x2="111" y2="132" stroke="rgba(96,114,138,0.26)" strokeWidth="1.1" />
                <line x1="249" y1="90" x2="249" y2="132" stroke="rgba(96,114,138,0.26)" strokeWidth="1.1" />
              </g>

              {/* Ceramic outer Fresnel rim highlight */}
              <path
                d={headPath}
                fill="none"
                stroke="rgba(255,255,255,0.78)"
                strokeWidth="1.05"
              />

              {/* Subtle bezel recess shadow ring */}
              <path
                d={visorBezelPath}
                fill="none"
                stroke="rgba(78,96,120,0.34)"
                strokeWidth="2.8"
              />

              {/* Thick dark anodized bezel frame */}
              <path d={visorBezelPath} fill="url(#nova-bezel-grad)" />
              <path
                d={visorBezelPath}
                fill="none"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="1.1"
              />

              {/* Deep sapphire obsidian glass visor */}
              <path d={visorGlassPath} fill="url(#nova-visor-bg)" />

              {/* Animated LED expressions inside glass visor */}
              <g clipPath="url(#nova-visor-clip)">
                {/* Subtle tactile OLED pixel micro-grid */}
                <rect x="116" y="56" width="128" height="108" fill="url(#nova-oled-grid)" />

                {/* Internal soft phosphor screen glow reflecting onto visor */}
                <ellipse
                  cx="180"
                  cy="112"
                  rx="48"
                  ry="32"
                  fill={isError ? '#f59e0b' : '#26c9ff'}
                  opacity={
                    isListening
                      ? 0.2
                      : isSpeaking
                      ? 0.14
                      : isThinking
                      ? 0.14
                      : isError
                      ? 0.15
                      : 0.08
                  }
                  filter="url(#nova-blur-soft)"
                  style={{ transition: 'opacity 300ms ease' }}
                />

                {/* Eyes */}
                <g filter="url(#nova-cyan-glow)">
                  {isSleeping && (
                    <g opacity="0.82">
                      <path
                        d="M138 102 Q150 110 162 102"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="5.2"
                        strokeLinecap="round"
                      />
                      <path
                        d="M198 102 Q210 110 222 102"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="5.2"
                        strokeLinecap="round"
                      />
                    </g>
                  )}

                  {(state === 'idle' || isWaking) && (
                    <g className={isWaking ? '' : 'anim-blink'} style={{ transformOrigin: '180px 100px' }}>
                      <path
                        d="M137 104 Q150 87 163 104"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="7"
                        strokeLinecap="round"
                      />
                      <path
                        d="M197 104 Q210 87 223 104"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="7"
                        strokeLinecap="round"
                      />
                      <path
                        d="M139 103 Q150 89.5 161 103"
                        fill="none"
                        stroke={eyeCore}
                        strokeWidth="2.9"
                        strokeLinecap="round"
                      />
                      <path
                        d="M199 103 Q210 89.5 221 103"
                        fill="none"
                        stroke={eyeCore}
                        strokeWidth="2.9"
                        strokeLinecap="round"
                      />
                    </g>
                  )}

                  {isListening && (
                    <g className="anim-eye-pulse" style={{ transformOrigin: '180px 100px' }}>
                      <rect x="139" y="84" width="21" height="29" rx="10.5" fill={eyeColor} />
                      <rect x="200" y="84" width="21" height="29" rx="10.5" fill={eyeColor} />
                      <rect x="142" y="87" width="15" height="23" rx="7.5" fill={eyeCore} opacity="0.9" />
                      <rect x="203" y="87" width="15" height="23" rx="7.5" fill={eyeCore} opacity="0.9" />
                    </g>
                  )}

                  {isThinking && (
                    <g>
                      <rect x="138" y="95" width="84" height="11" rx="5.5" fill="rgba(56,189,248,0.18)" />
                      <g className="anim-scan">
                        <rect x="164" y="95" width="32" height="11" rx="5.5" fill={eyeColor} />
                        <rect x="168" y="97.5" width="24" height="6" rx="3" fill={eyeCore} opacity="0.88" />
                      </g>
                    </g>
                  )}

                  {isSpeaking && (
                    <g className="anim-blink" style={{ transformOrigin: '180px 99px' }}>
                      <path
                        d="M138 102 Q150 86 162 102"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="6.8"
                        strokeLinecap="round"
                      />
                      <path
                        d="M198 102 Q210 86 222 102"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="6.8"
                        strokeLinecap="round"
                      />
                      <path
                        d="M140 101 Q150 88.5 160 101"
                        fill="none"
                        stroke={eyeCore}
                        strokeWidth="2.7"
                        strokeLinecap="round"
                      />
                      <path
                        d="M200 101 Q210 88.5 220 101"
                        fill="none"
                        stroke={eyeCore}
                        strokeWidth="2.7"
                        strokeLinecap="round"
                      />
                    </g>
                  )}

                  {isError && (
                    <g>
                      <path
                        d="M139 95 L159 105"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="5.8"
                        strokeLinecap="round"
                      />
                      <path
                        d="M221 95 L201 105"
                        fill="none"
                        stroke={eyeColor}
                        strokeWidth="5.8"
                        strokeLinecap="round"
                      />
                    </g>
                  )}
                </g>

                {/* Cute glowing mouth / live voice waveform */}
                <g filter="url(#nova-cyan-glow)">
                  {isSleeping && (
                    <line
                      x1="170"
                      y1="129"
                      x2="190"
                      y2="129"
                      stroke={eyeColor}
                      strokeWidth="3.8"
                      strokeLinecap="round"
                      opacity="0.72"
                    />
                  )}

                  {(state === 'idle' || isWaking) && (
                    <g>
                      <path
                        d={
                          isWaking
                            ? 'M161 114 Q180 108 199 114 C196 138, 189 149, 180 149 C171 149, 164 138, 161 114 Z'
                            : 'M164 115 Q180 110 196 115 C194 135, 187 146, 180 146 C173 146, 166 135, 164 115 Z'
                        }
                        fill={eyeColor}
                      />
                      <path
                        d={
                          isWaking
                            ? 'M165 117 Q180 112.5 195 117 C192.5 134, 187 144, 180 144 C173 144, 167.5 134, 165 117 Z'
                            : 'M168 118 Q180 114 192 118 C190 132, 185.5 141, 180 141 C174.5 141, 170 132, 168 118 Z'
                        }
                        fill={eyeCore}
                        opacity="0.94"
                      />
                    </g>
                  )}

                  {isListening && (
                    <g>
                      <ellipse
                        cx="180"
                        cy="129"
                        rx="10.5"
                        ry={7 + clampedMouth * 4}
                        fill={eyeColor}
                      />
                      <ellipse
                        cx="180"
                        cy="129"
                        rx="7"
                        ry={4.5 + clampedMouth * 2.5}
                        fill={eyeCore}
                        opacity="0.92"
                      />
                    </g>
                  )}

                  {isThinking && (
                    <g fill={eyeColor}>
                      <circle cx="166" cy="129" r="3.6" opacity="0.58" />
                      <circle cx="180" cy="129" r="4.4" fill={eyeCore} />
                      <circle cx="194" cy="129" r="3.6" opacity="0.58" />
                    </g>
                  )}

                  {isSpeaking && (
                    <g>
                      {clampedMouth > 0.42 ? (
                        mouthBars.map((h, i) => (
                          <rect
                            key={i}
                            x={156 + i * 11}
                            y={128 - h / 2}
                            width="6.5"
                            height={h}
                            rx="3.25"
                            fill={i === 2 ? eyeCore : eyeColor}
                          />
                        ))
                      ) : (
                        <rect
                          x="165"
                          y={128 - mouthOpenHeight / 2}
                          width="30"
                          height={mouthOpenHeight}
                          rx={mouthOpenHeight / 2}
                          fill={eyeCore}
                        />
                      )}
                    </g>
                  )}

                  {isError && (
                    <path
                      d="M164 134 Q172 126 180 133 Q188 140 196 132"
                      fill="none"
                      stroke={eyeGlow}
                      strokeWidth="4.4"
                      strokeLinecap="round"
                    />
                  )}
                </g>

                {/* Optical inner vignette for curved glass depth */}
                <path d={visorGlassPath} fill="url(#nova-visor-vignette)" />

                {/* Soft dual studio glass reflections */}
                <path
                  d="M118 58 L212 58 L160 162 L118 162 Z"
                  fill="url(#nova-visor-sheen)"
                />
                <path
                  d="M138 69 Q178 62 216 69"
                  fill="none"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  filter="url(#nova-blur-xs)"
                />
                <path
                  d="M214 146 Q226 140 231 124"
                  fill="none"
                  stroke="rgba(162,226,255,0.16)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  filter="url(#nova-blur-xs)"
                />
              </g>
            </g>
          </g>
        </svg>
      </button>

      {/* Soft breathing floor shadow */}
      <div
        aria-hidden="true"
        className="anim-shadow-breathe pointer-events-none absolute bottom-1 left-1/2 h-4 w-32 rounded-full"
        style={{
          background: 'radial-gradient(ellipse at center, rgba(64,96,138,0.36) 0%, rgba(64,96,138,0) 74%)',
          filter: 'blur(3px)',
        }}
      />
    </div>
  );
}
