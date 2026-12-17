<template>
  <MarkdownPanel
    ref="panel"
    :content="content"
    :state="state"
    :error="error"
    :outline-enabled="outlineEnabled"
    :translate="translate"
    v-bind="annotationProps"
    @open-file="emit('openFile', $event)"
  />
</template>
<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import { MarkdownPanel } from '@korus-dev/agent-ui-sdk';
import { translate } from '../i18n';
import { markdownEditorKey, useChatTextAnnotations, type MarkdownAnnotationInput } from './use-chat-text-annotations';

const props = withDefaults(defineProps<{
  content: string; error?: string | null; outlineEnabled?: boolean; state?: 'idle' | 'loading' | 'error';
  agentId?: string; path?: string; active?: boolean;
}>(), { error: null, outlineEnabled: false, state: 'idle' });
const emit = defineEmits<{ openFile: [href: string] }>();

const panel = ref<{ revealAnnotation?: (id: string) => Promise<{ status: string }> }>();
const editor = inject(markdownEditorKey, null);
const drafts = useChatTextAnnotations({ currentAgentId: () => props.agentId });
// The revision is compared in memory only. Never put the full source in the prompt.
const identity = computed(() => props.agentId && props.path
  ? { id: JSON.stringify([props.agentId, props.path]), revision: props.content }
  : undefined);
// Older panels forward unknown props to the DOM. Only opt in when the panel exposes the API.
const annotationProps = computed(() => panel.value?.revealAnnotation && identity.value ? {
  annotationDocument: identity.value,
  annotatable: props.active,
  annotations: drafts.activeAnnotations.value.flatMap((draft, index) =>
    'path' in draft && draft.anchor.document.id === identity.value?.id ? [{ ...draft, number: index + 1 }] : [],
  ),
  onAnnotate: add,
  onEditAnnotation: openReview,
  onUpdateAnnotation: ({ id, comment }: { id: string; comment: string }) => drafts.edit(id, comment),
} : {});
function add(input: MarkdownAnnotationInput): void {
  if (props.path && props.active) drafts.addMarkdown(props.path, input);
}
function openReview(id: string): void {
  if (props.agentId && props.active) editor?.edit(props.agentId, id);
}
watch(() => props.active && identity.value?.id, (id, _, cleanup) => {
  if (!id || !editor) return;
  editor.panels.set(id, async key => (await panel.value?.revealAnnotation?.(key))?.status === 'resolved');
  cleanup(() => editor.panels.delete(id));
}, { immediate: true });
</script>
