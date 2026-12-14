import { useMemo } from 'react';
import { create, toDataURL } from 'qrcode';

/** QR codes drawn as crisp SVG on screen, and as PNG for download and print. */

const QUIET_ZONE = 2;
const INK = '#0e1726';

function qrPath(value: string): { d: string; size: number } {
  const modules = create(value, { errorCorrectionLevel: 'M' }).modules;
  const parts: string[] = [];
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) parts.push(`M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`);
    }
  }
  return { d: parts.join(''), size: modules.size + QUIET_ZONE * 2 };
}

export function QrCode({ value, label, size = 132 }: { value: string; label: string; size?: number }) {
  const { d, size: grid } = useMemo(() => qrPath(value), [value]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${grid} ${grid}`} width={size} height={size} shapeRendering="crispEdges" className="qr">
      <rect width={grid} height={grid} fill="#fff" />
      <path d={d} fill={INK} />
    </svg>
  );
}

/** A large PNG of the code as a data URL, for downloading and printing. */
export function qrPng(value: string): Promise<string> {
  return toDataURL(value, { errorCorrectionLevel: 'M', width: 720, margin: 2, color: { dark: INK, light: '#ffffff' } });
}
