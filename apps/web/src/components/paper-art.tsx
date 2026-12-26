/**
 * Decorative paper artefacts for the first screen: a rail ticket stub, a reroute
 * slice and a rubber stamp. All ink is inline SVG so the offline demo stays
 * self-contained, and every string that carries meaning is repeated as text in
 * the surrounding caption rather than hidden inside the picture.
 */
export function TicketStubArt({ className = '' }: { className?: string }) {
  let cursor = 30;
  const bars = [2, 1, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 1, 2, 1, 3, 1, 1, 2, 2, 1, 1];
  const barcode = bars.map((width, index) => {
    const x = cursor;
    cursor += width + 2.4;
    return <rect key={index} x={x} y="197" width={width} height={34} fill="#22322a" opacity={index % 3 === 0 ? 0.74 : 0.4} />;
  });
  return <svg className={`paper-art ticket-art ${className}`} viewBox="0 0 460 280" role="presentation" aria-hidden="true" focusable="false">
    <defs>
      <pattern id="ticket-guilloche" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <path d="M0 0H6" stroke="#b9ad93" strokeWidth="0.4" />
      </pattern>
      <clipPath id="ticket-clip"><rect x="7" y="7" width="446" height="266" rx="5" /></clipPath>
    </defs>
    <rect x="7" y="7" width="446" height="266" rx="5" fill="#fbf7ea" stroke="#d5cbb2" />
    <g clipPath="url(#ticket-clip)" opacity="0.45"><rect x="7" y="7" width="446" height="266" fill="url(#ticket-guilloche)" /></g>
    <path d="M330 20V260" stroke="#c3b79c" strokeWidth="1.4" strokeDasharray="2 6" />
    <circle cx="7" cy="140" r="10" fill="#f5f4ef" />
    <circle cx="453" cy="140" r="10" fill="#f5f4ef" />
    <text x="30" y="44" className="art-kicker">向野 · MORROW</text>
    <text x="28" y="96" className="art-code">G100</text>
    <text x="28" y="126" className="art-title">深圳北 → 杭州东</text>
    <text x="28" y="156" className="art-meta"><tspan className="art-num">12.20</tspan> 周日 · <tspan className="art-num">08:15</tspan> 开</text>
    <text x="28" y="177" className="art-meta"><tspan className="art-num">07</tspan> 车 <tspan className="art-num">12A</tspan> · 二等座</text>
    <g>{barcode}</g>
    <text x="30" y="254" className="art-kicker">MORROW / 0042</text>
    <text x="444" y="44" className="art-kicker" textAnchor="end">存 根</text>
    <text x="352" y="104" className="art-fare">¥553</text>
    <text x="352" y="126" className="art-meta"><tspan className="art-num">2</tspan> 人 · 单程</text>
    <g transform="rotate(-11 392 166)" opacity="0.85">
      <circle cx="392" cy="166" r="27" fill="none" stroke="#9c4a36" strokeWidth="2" />
      <circle cx="392" cy="166" r="22" fill="none" stroke="#9c4a36" strokeWidth="0.8" />
      <text x="392" y="171" textAnchor="middle" className="art-stamp-red">已订</text>
    </g>
  </svg>;
}

export function RouteSliceArt({ className = '' }: { className?: string }) {
  return <svg className={`paper-art route-art ${className}`} viewBox="0 0 400 300" role="presentation" aria-hidden="true" focusable="false">
    <defs>
      <pattern id="slice-halftone" width="7" height="7" patternUnits="userSpaceOnUse">
        <circle cx="1.1" cy="1.1" r="0.85" fill="#b3ab92" />
      </pattern>
      <pattern id="slice-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(38)">
        <path d="M0 0V8" stroke="#b9c8b2" strokeWidth="1.6" />
      </pattern>
    </defs>
    <rect width="400" height="300" fill="#f7f2e3" />
    <path d="M0 0H400V96C318 82 250 118 176 104S54 66 0 88Z" fill="url(#slice-hatch)" opacity="0.55" />
    <rect width="400" height="300" fill="url(#slice-halftone)" opacity="0.5" />
    <g fill="none" stroke="#cfd7c6" strokeWidth="1">
      <path d="M-20 72C58 50 96 100 158 88S268 36 340 58 410 84 430 70" />
      <path d="M-20 112C54 88 100 138 166 126S272 74 344 94 408 122 430 110" />
      <path d="M-20 152C44 132 96 178 168 164S276 122 348 140 412 166 432 156" />
      <path d="M-20 214C60 196 108 234 178 224S280 186 352 202 414 228 434 220" />
    </g>
    <path d="M54 236C94 212 106 176 148 160S216 148 250 120 300 88 344 78" fill="none" stroke="#315746" strokeWidth="3" strokeLinecap="round" />
    <path d="M54 236C104 240 148 216 176 196S214 168 250 150 300 112 344 78" fill="none" stroke="#9c4a36" strokeWidth="2.4" strokeDasharray="7 6" strokeLinecap="round" />
    <g>
      <circle cx="54" cy="236" r="5" fill="#315746" stroke="#fbf7ea" strokeWidth="3" />
      <circle cx="344" cy="78" r="6" fill="#22322a" stroke="#fbf7ea" strokeWidth="3" />
      <circle cx="250" cy="120" r="3.4" fill="#9c4a36" stroke="#fbf7ea" strokeWidth="2" />
    </g>
    <g transform="rotate(-16 286 176)">
      <rect x="252" y="160" width="68" height="20" rx="3" fill="#fbf7ea" stroke="#c3b79c" />
      <text x="286" y="174" textAnchor="middle" className="art-kicker">改道</text>
    </g>
    <text x="54" y="272" className="art-meta">近馆 <tspan className="art-num">15:45</tspan></text>
    <text x="272" y="60" className="art-meta">返程 <tspan className="art-num">16:30</tspan></text>
    <g transform="translate(304 262)">
      <path d="M0 0H56" stroke="#22322a" strokeWidth="2" />
      <path d="M0 -4V4M28 -3V3M56 -4V4" stroke="#22322a" strokeWidth="1" />
      <text x="0" y="16" className="art-kicker"><tspan className="art-num">500 M</tspan></text>
    </g>
  </svg>;
}

export function StampArt({ className = '' }: { className?: string }) {
  return <svg className={`paper-art stamp-art ${className}`} viewBox="0 0 180 180" role="presentation" aria-hidden="true" focusable="false">
    <g transform="rotate(-9 90 90)">
      <circle cx="90" cy="90" r="72" fill="none" stroke="#315746" strokeWidth="2.6" opacity="0.78" />
      <circle cx="90" cy="90" r="62" fill="none" stroke="#315746" strokeWidth="0.9" opacity="0.6" strokeDasharray="3 4" />
      <text x="90" y="78" textAnchor="middle" className="art-stamp-cn">向野</text>
      <text x="90" y="100" textAnchor="middle" className="art-kicker">MORROW</text>
      <text x="90" y="124" textAnchor="middle" className="art-stamp-mono">12 · 20</text>
    </g>
  </svg>;
}
