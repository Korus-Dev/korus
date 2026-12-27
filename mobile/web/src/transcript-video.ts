import { maxVideoPreviewBytes, type CompanionFilePreview } from '@workspace/core/companion-files';

type Part = NonNullable<CompanionFilePreview['video']>;
export type VideoRange = { start: number; end: number; size: number; mime: string; data: string };
const blockSize = 512 * 1024;

// Keep binary blocks for one bounded preview, including out-of-order MP4 probes.
// Replaying a complete file can then bypass both the relay and the native bridge.
export function videoStream(mime: string, first: Part, fetch: (offset: number) => Promise<Part>) {
  const token = crypto.randomUUID();
  const { size, version } = first;
  const blocks = new Map<number, Promise<Blob>>();
  const parts: Blob[] = [];
  let received = 0;
  function decode(part: Part, offset: number) {
    if (!version || part.version !== version || part.size !== size || !Number.isSafeInteger(size) ||
        size <= 0 || size > maxVideoPreviewBytes || !part.data || part.data.length > 700_000 ||
        part.nextOffset !== Math.min(size, offset + blockSize)) throw new Error('Invalid video chunk.');
    const data = atob(part.data);
    if (offset + data.length !== part.nextOffset) throw new Error('Invalid video offset.');
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
    received += bytes.length;
    const blob = new Blob([bytes]);
    parts[offset / blockSize] = blob;
    return blob;
  }
  blocks.set(0, Promise.resolve(decode(first, 0)));
  function blockAt(offset: number) {
    let block = blocks.get(offset);
    if (!block) {
      block = fetch(offset).then(part => decode(part, offset));
      blocks.set(offset, block);
    }
    return block;
  }
  return {
    token, version,
    complete: () => received === size ? new Blob(parts, { type: mime }) : undefined,
    async read(range = ''): Promise<VideoRange | null> {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range || 'bytes=0-');
      if (!match || (!match[1] && !match[2])) return null;
      const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start > end) return null;
      const offset = start - start % blockSize;
      const block = blockAt(offset);
      // Overlap one desktop round trip with playback, within the requested range.
      // The next read observes the same promise, including any revision error.
      if (offset + blockSize <= end) void blockAt(offset + blockSize).catch(() => {});
      const slice = (await block).slice(start - offset, end + 1 - offset);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(slice);
      });
      return { start, end, size, mime, data };
    },
  };
}
