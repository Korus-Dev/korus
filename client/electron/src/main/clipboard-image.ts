import { nativeImage, type Clipboard } from 'electron';

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pixelsPerMeterAtOneX = 72 / 0.0254;

// Prefer the original macOS bytes: Chromium's decoded PNG may lose Retina density.
const pngFormats = [
  'electron application/osclipboard;format="public.png"',
  'electron application/osclipboard;format="Apple PNG pasteboard type"',
  'image/png',
];

export async function readClipboardPngBuffer(clipboard: Pick<Clipboard, 'read'>): Promise<Buffer | undefined> {
  for (const item of await clipboard.read()) {
    const formats = [...pngFormats, ...item.types.filter(type => type.startsWith('image/') && type !== 'image/png')];
    for (const format of formats) {
      if (!item.types.includes(format)) continue;
      try {
        const blob = await item.getType(format);
        if (!('arrayBuffer' in blob)) continue;
        const bytes = Buffer.from(await blob.arrayBuffer());
        if (!bytes.length) continue;
        if (pngFormats.includes(format)) return bytes;
        const image = nativeImage.createFromBuffer(bytes);
        if (!image.isEmpty()) return image.toPNG();
      } catch {
        // A promised clipboard representation can disappear. Try the next one.
      }
    }
  }
}

export function detectPngRetinaPixelRatio(data: Uint8Array): 2 | undefined {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buffer.length < pngSignature.length || !buffer.subarray(0, pngSignature.length).equals(pngSignature)) {
    return undefined;
  }

  let offset = pngSignature.length;
  while (offset + 12 <= buffer.length) {
    const dataLength = buffer.readUInt32BE(offset);
    const dataOffset = offset + 8;
    const nextOffset = dataOffset + dataLength + 4;
    if (nextOffset > buffer.length) return undefined;

    const chunkType = buffer.toString('ascii', offset + 4, dataOffset);
    if (chunkType === 'pHYs' && dataLength === 9) {
      const xScale = buffer.readUInt32BE(dataOffset) / pixelsPerMeterAtOneX;
      const yScale = buffer.readUInt32BE(dataOffset + 4) / pixelsPerMeterAtOneX;
      const unitIsMeters = buffer[dataOffset + 8] === 1;
      return unitIsMeters && isApproximatelyTwoX(xScale) && isApproximatelyTwoX(yScale) ? 2 : undefined;
    }

    offset = nextOffset;
  }

  return undefined;
}

function isApproximatelyTwoX(scale: number): boolean {
  return scale >= 1.75 && scale <= 2.25;
}
