// Flat illustrations for each kind of shop, in the brand colours only.
import type { ReactElement } from 'react';

const C = { brand: '#4a52e0', deep: '#343bb8', soft: '#8b91ff', tint: '#e6e8ff', amber: '#f5a524', sand: '#ffe2ad', ink: '#0b0f1a', white: '#fff' };
const line = { stroke: C.ink, strokeWidth: 4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };

const ART: Record<string, ReactElement> = {
  supermarket: (
    <>
      <rect x="44" y="26" width="18" height="22" rx="3" fill={C.amber} />
      <rect x="64" y="20" width="14" height="28" rx="3" fill={C.brand} />
      <circle cx="87" cy="38" r="9" fill={C.soft} />
      <path d="M34 44h68l-10 30H42z" fill={C.tint} />
      <path d="M14 28h14l12 46h52l10-30H32" {...line} />
      <path d="M40 74l3 10h50" {...line} />
      <circle cx="48" cy="96" r="7" fill={C.ink} />
      <circle cx="86" cy="96" r="7" fill={C.ink} />
    </>
  ),
  general_retail: (
    <>
      <rect x="18" y="16" width="84" height="12" rx="4" fill={C.ink} />
      <rect x="22" y="40" width="76" height="66" rx="4" fill={C.white} stroke={C.ink} strokeWidth="4" />
      {[0, 1, 2, 3].map((i) => (
        <g key={i} fill={i % 2 ? C.tint : C.brand} stroke={C.ink} strokeWidth="2.5" strokeLinejoin="round">
          <rect x={14 + i * 23} y="26" width="23" height="18" />
          <path d={`M${14 + i * 23} 44a11.5 11.5 0 0 0 23 0z`} />
        </g>
      ))}
      <rect x="14" y="26" width="92" height="18" fill="none" stroke={C.ink} strokeWidth="3" />
      <rect x="30" y="66" width="22" height="18" rx="2" fill={C.tint} stroke={C.ink} strokeWidth="3" />
      <rect x="62" y="66" width="26" height="40" rx="2" fill={C.amber} stroke={C.ink} strokeWidth="3" />
      <circle cx="82" cy="88" r="2.5" fill={C.ink} />
    </>
  ),
  restaurant: (
    <>
      <path d="M44 30c-4-5 4-9 0-14M60 28c-4-5 4-9 0-14M76 30c-4-5 4-9 0-14" stroke={C.soft} strokeWidth="3.5" strokeLinecap="round" fill="none" />
      <circle cx="60" cy="72" r="34" fill={C.white} stroke={C.ink} strokeWidth="4" />
      <circle cx="60" cy="72" r="22" fill={C.tint} />
      <circle cx="54" cy="68" r="9" fill={C.amber} />
      <circle cx="68" cy="76" r="7" fill={C.brand} />
      <path d="M12 44v14a5 5 0 0 0 10 0V44M17 62v42" {...line} />
      <path d="M104 44c-8 6-8 22 0 28v32" {...line} />
    </>
  ),
  fashion_store: (
    <>
      <path d="M60 24v-4a7 7 0 1 1 7-7" {...line} strokeWidth="3.5" />
      <path d="M60 24L26 40h68z" {...line} strokeWidth="3.5" />
      <path d="M48 40l-4 18-20 50h72L76 58l-4-18q-12 9-24 0z" fill={C.brand} />
      <rect x="43" y="56" width="34" height="7" rx="2" fill={C.amber} />
      <path d="M40 80l-6 26M60 70v36M80 80l6 26" stroke={C.deep} strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  pharmacy: (
    <>
      <rect x="34" y="14" width="40" height="16" rx="4" fill={C.ink} />
      <rect x="28" y="28" width="52" height="78" rx="12" fill={C.white} stroke={C.ink} strokeWidth="4" />
      <rect x="30" y="48" width="48" height="34" fill={C.tint} />
      <rect x="50" y="53" width="8" height="24" rx="2" fill={C.brand} />
      <rect x="42" y="61" width="24" height="8" rx="2" fill={C.brand} />
      <g transform="rotate(-35 94 88)">
        <path d="M94 79h-9a9 9 0 0 0 0 18h9z" fill={C.amber} />
        <path d="M94 79h9a9 9 0 0 1 0 18h-9z" fill={C.brand} />
      </g>
    </>
  ),
  electronics_gadget: (
    <>
      <rect x="34" y="10" width="50" height="100" rx="11" fill={C.ink} />
      <rect x="39" y="22" width="40" height="74" rx="5" fill={C.tint} />
      <rect x="52" y="15" width="14" height="3.5" rx="1.75" fill="#3a4056" />
      {[0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => (
        <rect key={`${r}-${c}`} x={44 + c * 11} y={30 + r * 12} width="8" height="8" rx="2" fill={[C.brand, C.amber, C.white][(r + c) % 3]} />
      )))}
      <rect x="44" y="70" width="30" height="16" rx="3" fill={C.brand} />
      <circle cx="59" cy="103" r="2.5" fill="#3a4056" />
      <path d="M94 42a14 14 0 0 1 0 22M101 35a24 24 0 0 1 0 36" stroke={C.brand} strokeWidth="3.5" strokeLinecap="round" fill="none" />
    </>
  ),
  beauty_cosmetics: (
    <>
      <path d="M33 50V30l16-9v29z" fill={C.brand} />
      <rect x="30" y="48" width="22" height="18" rx="2" fill={C.amber} />
      <rect x="27" y="64" width="28" height="42" rx="4" fill={C.ink} />
      <circle cx="84" cy="78" r="24" fill={C.sand} stroke={C.ink} strokeWidth="4" />
      <circle cx="84" cy="78" r="15" fill={C.white} stroke={C.tint} strokeWidth="3" />
      <path d="M78 72l8-6" stroke={C.tint} strokeWidth="3" strokeLinecap="round" />
      <path d="M92 22l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill={C.amber} />
    </>
  ),
  fabric_textile: (
    <>
      <path d="M26 58h52l10 46q-14-8-28 0t-28 0z" fill={C.soft} />
      {[36, 50, 64, 78].map((x) => <path key={x} d={`M${x} 60l${(x - 50) / 6 + 2} 40`} stroke={C.amber} strokeWidth="3.5" strokeLinecap="round" strokeDasharray="1 7" />)}
      <rect x="20" y="24" width="64" height="36" fill={C.brand} />
      <ellipse cx="20" cy="42" rx="8" ry="18" fill={C.deep} />
      <ellipse cx="84" cy="42" rx="8" ry="18" fill={C.tint} stroke={C.brand} strokeWidth="3" />
      <ellipse cx="84" cy="42" rx="3" ry="6" fill={C.ink} />
      <path d="M30 34h44M30 50h44" stroke={C.deep} strokeWidth="2.5" strokeLinecap="round" />
    </>
  ),
  building_materials: (
    <>
      {[[16, 80], [50, 80], [84, 80], [33, 58], [67, 58], [50, 36]].map(([x, y], i) => (
        <rect key={i} x={x} y={y} width="32" height="20" rx="3" fill={i % 2 ? C.brand : C.amber} stroke={C.white} strokeWidth="3" />
      ))}
      <path d="M86 16l18 18-10 4-12-12z" fill={C.ink} />
      <path d="M88 30L62 52" {...line} strokeWidth="3.5" />
      <rect x="10" y="100" width="108" height="6" rx="3" fill={C.ink} />
    </>
  ),
  tailor: (
    <>
      <rect x="22" y="16" width="46" height="9" rx="3" fill={C.ink} />
      <rect x="28" y="25" width="34" height="58" fill={C.brand} />
      <path d="M28 36h34M28 48h34M28 60h34M28 72h34" stroke={C.deep} strokeWidth="2.5" />
      <rect x="22" y="83" width="46" height="9" rx="3" fill={C.ink} />
      <path d="M62 42q30 4 24-24" stroke={C.amber} strokeWidth="2.5" fill="none" strokeLinecap="round" />
      <path d="M84 14l16 78" stroke={C.ink} strokeWidth="3.5" strokeLinecap="round" />
      <ellipse cx="85" cy="20" rx="2" ry="4" transform="rotate(-11 85 20)" fill={C.white} />
      <rect x="8" y="98" width="104" height="12" rx="3" fill={C.amber} />
      {Array.from({ length: 12 }, (_, i) => <path key={i} d={`M${14 + i * 8.5} 98v${i % 2 ? 4 : 7}`} stroke={C.ink} strokeWidth="2" />)}
    </>
  ),
  stationery: (
    <>
      <rect x="18" y="80" width="70" height="14" rx="3" fill={C.amber} stroke={C.ink} strokeWidth="3" />
      <rect x="24" y="64" width="62" height="16" rx="3" fill={C.brand} stroke={C.ink} strokeWidth="3" />
      <rect x="16" y="48" width="66" height="16" rx="3" fill={C.tint} stroke={C.ink} strokeWidth="3" />
      <path d="M24 56h50" stroke={C.soft} strokeWidth="2.5" strokeLinecap="round" />
      <g transform="rotate(35 96 54)">
        <rect x="90" y="14" width="12" height="70" rx="2" fill={C.amber} stroke={C.ink} strokeWidth="3" />
        <path d="M90 84l6 14 6-14z" fill={C.sand} stroke={C.ink} strokeWidth="3" strokeLinejoin="round" />
        <rect x="90" y="14" width="12" height="10" rx="2" fill={C.brand} stroke={C.ink} strokeWidth="3" />
      </g>
      <rect x="10" y="100" width="100" height="6" rx="3" fill={C.ink} />
    </>
  ),
  other: (
    <>
      <path d="M46 36v-8a6 6 0 0 1 6-6h16a6 6 0 0 1 6 6v8" {...line} />
      <rect x="18" y="36" width="84" height="66" rx="10" fill={C.brand} stroke={C.ink} strokeWidth="4" />
      <path d="M18 62h84" stroke={C.deep} strokeWidth="4" />
      <rect x="52" y="56" width="16" height="14" rx="3" fill={C.amber} stroke={C.ink} strokeWidth="3" />
      <path d="M96 14l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill={C.amber} />
    </>
  ),
};

export function ShopArt({ id, className = '' }: { id: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" className={className} aria-hidden="true" focusable="false">
      {ART[id] ?? ART.general_retail}
    </svg>
  );
}
