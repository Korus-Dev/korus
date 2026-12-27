import { shallowRef } from 'vue';
import { readConversationDiff, type ConversationDiffContent } from '@workspace/core/conversation-diffs';
import type { ConversationContentInput, ConversationContentChunk } from '@workspace/core/contracts/conversation';
import { videoStream } from './transcript-video';
import { videoMimeType, type CompanionFileInput, type CompanionFilePreview } from '@workspace/core/companion-files';

type FileInput = CompanionFileInput & { diffContent?: ConversationDiffContent };
export type TranscriptFileState = {
  input: FileInput;
  mode: 'diff' | 'source' | 'preview';
  status: 'loading' | 'ready' | 'error';
  preview: CompanionFilePreview | null;
  video?: { url?: string };
};
export const isHtmlFile = (path: string) => /\.html?$/i.test(path);

/** One open preview; bounded, memory-only reuse within the same conversation revision. */
export function createTranscriptFiles(options: { agentId(): string | undefined; revision(): string; post(message: Record<string, unknown>): void; readContent(agentId: string, input: ConversationContentInput): Promise<ConversationContentChunk> }) {
  const state = shallowRef<TranscriptFileState | null>(null);
  const cache = new Map<string, CompanionFilePreview>();
  let pending: { id: string; agentId: string; key: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let focusReturn: HTMLElement | null = null;
  let video: ReturnType<typeof videoStream> | undefined;
  let replay: { path: string; version: string; file: Blob } | undefined;
  type Part = NonNullable<CompanionFilePreview['video']>;
  const reads = new Map<string, { resolve(part: Part): void; reject(): void; timer: ReturnType<typeof setTimeout> }>();
  function cancel() {
    const url = state.value?.video?.url;
    if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    if (pending) clearTimeout(pending.timer);
    pending = undefined; video = undefined;
    for (const read of reads.values()) { clearTimeout(read.timer); read.reject(); }
    reads.clear();
  }
  async function readVideo(token: string, range?: string) {
    const current = video;
    if (!current || current.token !== token) return null;
    try {
      const result = await current.read(range);
      return current === video ? result : null;
    } catch {
      if (current === video && state.value) {
        cancel();
        state.value = { ...state.value, status: 'error' };
      }
      return null;
    }
  }
  function fetchVideo(agentId: string, path: string, videoOffset: number) {
    return new Promise<Part>((resolve, reject) => {
      if (reads.size >= 8) { reject(); return; }
      const requestId = crypto.randomUUID();
      const timer = setTimeout(reject, 30_000);
      reads.set(requestId, { resolve, reject, timer });
      options.post({ type: 'readFilePreview', requestId, agentId, input: { path, videoOffset } });
    });
  }
  function close() {
    const wasOpen = state.value !== null;
    cancel(); state.value = null;
    if (wasOpen) options.post({ type: 'filePreviewVisibility', open: false });
    focusReturn?.focus(); focusReturn = null;
  }
  function reset() { close(); cache.clear(); replay = undefined; }
  function videoEnded() {
    const file = video?.complete();
    if (!file || !video || !state.value?.video) return;
    replay = { path: state.value.input.path, version: video.version, file };
    cancel();
    state.value = { ...state.value, video: { url: URL.createObjectURL(file) } };
  }
  function open(input: FileInput, refresh = false) {
    const agentId = options.agentId(); if (!agentId) return;
    if (!state.value) focusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancel();
    const mime = videoMimeType(input.path);
    if (mime && (refresh || replay?.path !== input.path)) replay = undefined;
    const key = JSON.stringify([options.revision(), input.path, input.action, input.turnId, input.diffContent?.contentId]);
    const preview = refresh ? null : cache.get(key) ?? null;
    const mode = refresh && state.value ? state.value.mode
      : input.action === 'edit' || input.action === 'create' ? 'diff'
      : isHtmlFile(input.path) && !input.line ? 'preview' : 'source';
    state.value = { input, mode, status: preview ? 'ready' : 'loading', preview, ...(mime && { video: {} }) };
    options.post({ type: 'filePreviewVisibility', open: true });
    if (preview) return;
    const { diffContent: _diff, ...fileInput } = input;
    request(agentId, key, mime ? { path: input.path, videoOffset: 0 } : fileInput);
  }
  function request(agentId: string, key: string, fileInput: CompanionFileInput) {
    if (pending) clearTimeout(pending.timer);
    const id = crypto.randomUUID();
    pending = { id, agentId, key, timer: setTimeout(() => {
      if (pending?.id !== id) return;
      cancel();
      if (state.value) state.value = { ...state.value, status: 'error' };
    }, 30_000) };
    options.post({ type: 'readFilePreview', requestId: id, agentId, input: fileInput });
  }
  async function receive(reply: { requestId: string; agentId: string; preview?: CompanionFilePreview; error?: string }) {
    const read = reads.get(reply.requestId);
    if (read) {
      clearTimeout(read.timer);
      reads.delete(reply.requestId);
      if (reply.agentId !== options.agentId() || reply.error || !reply.preview?.video) read.reject();
      else read.resolve(reply.preview.video);
      return;
    }
    if (!pending || pending.id !== reply.requestId || pending.agentId !== reply.agentId || reply.agentId !== options.agentId() || !state.value) return;
    const key = pending.key; const id = pending.id; const input = state.value.input;
    if (state.value.video) {
      cancel();
      const part = reply.preview?.video;
      try {
        if (reply.preview?.source?.kind === 'tooLarge') {
          state.value = { ...state.value, status: 'ready', preview: reply.preview };
          return;
        }
        if (!part || reply.error) throw new Error('Video unavailable.');
        // Reopening still checks the current grant and revision with the desktop.
        if (replay && replay.version === part.version && replay.file.size === part.size) {
          state.value = { ...state.value, status: 'ready', video: { url: URL.createObjectURL(replay.file) } };
          return;
        }
        replay = undefined;
        video = videoStream(videoMimeType(input.path)!, part, offset => fetchVideo(reply.agentId, input.path, offset));
        state.value = { ...state.value, status: 'ready', video: { url: '/preview-video/' + video.token } };
      } catch {
        state.value = { ...state.value, status: 'error' };
      }
      return;
    }
    if (input.diffContent) {
      try {
        const diff = await readConversationDiff(input.path, input.diffContent, value => options.readContent(reply.agentId, value), () => pending?.id === id && options.agentId() === reply.agentId);
        if (pending?.id !== id) return;
        reply = { ...reply, error: undefined, preview: { path: input.path, source: reply.preview?.source ?? null, diff, diffScope: 'turn' } };
      } catch {
        if (pending?.id !== id) return;
        cancel(); if (state.value) state.value = { ...state.value, status: 'error' }; return;
      }
    }
    cancel();
    if (!reply.preview || reply.error) { state.value = { ...state.value, status: 'error' }; return; }
    cache.set(key, reply.preview);
    const bytes = () => [...cache.values()].reduce((sum, item) => sum + (item.source?.content?.length ?? 0) * 2 + (item.diff?.length ?? 0) * 2, 0);
    while (cache.size > 3 || bytes() > 6 * 1024 * 1024) cache.delete(cache.keys().next().value!);
    state.value = { ...state.value, preview: reply.preview, status: 'ready' };
  }
  return { state, open, receive, readVideo, videoEnded, close, reset,
    mode(mode: TranscriptFileState['mode']) { if (state.value) state.value = { ...state.value, mode }; },
    refresh() { if (state.value) open(state.value.input, true); } };
}
