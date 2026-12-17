import { conversationAnnotationDrafts } from './conversation-annotation-drafts';
import { promptContentText, trimPromptContent, type PromptPart } from '@korus-dev/multi-agent-sdk/prompt';
import type { MessageTextSelection } from '@korus-dev/agent-ui-sdk';
import type { ReferenceSendPromptOptions } from '@korus-dev/multi-agent-sdk';
import { computed, reactive, type InjectionKey } from 'vue';

export type ChatTextSelection = MessageTextSelection & { textStart?: number; textBlockIndex?: number };

export type ChatTextAnnotation = Omit<ChatTextSelection, 'anchor'> & {
  comment: string;
  id: string;
};

// The 0.32.0 UI SDK pin predates the Markdown annotation types.
export type MarkdownAnnotationInput = {
  text: string;
  comment: string;
  anchor: {
    version: 1; document: { id: string; revision: string };
    start: number; end: number; exact: string; prefix: string; suffix: string;
  };
};
export type TextAnnotation = ChatTextAnnotation | (MarkdownAnnotationInput & { id: string; path: string });

export const markdownEditorKey: InjectionKey<{
  open: (agentId: string, path: string) => Promise<void>;
  edit: (agentId: string, id: string) => void;
  panels: Map<string, (id: string) => Promise<boolean>>;
}> = Symbol('markdown-editor');

export function useChatTextAnnotations(options: {
  currentAgentId: () => string | undefined;
}) {
  const draftState = conversationAnnotationDrafts('text', () => ({ drafts: reactive<Record<string, TextAnnotation[]>>({}), nextId: 0 }));
  const draftsByAgentId = draftState.drafts;

  const activeAnnotations = computed<readonly TextAnnotation[]>(() => {
    const agentId = options.currentAgentId();
    return agentId ? draftsByAgentId[agentId] ?? [] : [];
  });

  function add(selection: ChatTextSelection, comment: string): void {
    const agentId = options.currentAgentId();
    const text = selection.text.trim();
    const normalizedComment = comment.trim();
    if (!agentId || !text || !normalizedComment) return;
    draftState.nextId += 1;
    draftsByAgentId[agentId] = [
      ...(draftsByAgentId[agentId] ?? []),
      {
        id: `chat-text-annotation-${draftState.nextId}`,
        text,
        comment: normalizedComment,
        messageIndex: selection.messageIndex,
        role: selection.role,
        ...(selection.textStart === undefined ? {} : { textStart: selection.textStart }),
        ...(selection.textBlockIndex === undefined ? {} : { textBlockIndex: selection.textBlockIndex }),
        ...(selection.messageId ? { messageId: selection.messageId } : {}),
        ...(selection.turnId ? { turnId: selection.turnId } : {}),
      },
    ];
  }

  function addMarkdown(path: string, input: MarkdownAnnotationInput): void {
    const agentId = options.currentAgentId();
    if (!agentId || !path || !input.text.trim() || !input.comment.trim()) return;
    draftsByAgentId[agentId] = [...activeAnnotations.value, {
      ...input, path, comment: input.comment.trim(), id: `markdown-annotation-${++draftState.nextId}`,
    }];
  }

  function edit(annotationId: string, comment: string): void {
    const agentId = options.currentAgentId();
    if (!agentId || !comment.trim()) return;
    draftsByAgentId[agentId] = (draftsByAgentId[agentId] ?? []).map(annotation =>
      annotation.id === annotationId ? { ...annotation, comment: comment.trim() } : annotation);
  }

  function remove(annotationId: string): void {
    const agentId = options.currentAgentId();
    if (!agentId) return;
    draftsByAgentId[agentId] = (draftsByAgentId[agentId] ?? [])
      .filter((annotation) => annotation.id !== annotationId);
  }

  async function forward(
    prompt: string,
    sendOptions: ReferenceSendPromptOptions | undefined,
    send: (nextPrompt: string, nextOptions?: ReferenceSendPromptOptions) => void | Promise<void>,
  ): Promise<void> {
    const agentId = options.currentAgentId();
    const annotations = activeAnnotations.value;
    if (!agentId || annotations.length === 0) {
      await send(prompt, sendOptions);
      return;
    }
    const summary = annotationSummary(annotations);
    let nextOptions = sendOptions;
    if (sendOptions?.content !== undefined || summary.some(part => part.type === 'mention')) {
      const content = trimPromptContent(sendOptions?.content ?? [{ type: 'text', text: prompt }]);
      if (content.length) content.push({ type: 'text', text: '\n\n' });
      nextOptions = { ...sendOptions, content: [...content, ...summary] };
    }
    await send(formatChatTextAnnotationPrompt(annotations, prompt, summary), nextOptions);
    const submitted = new Set(annotations);
    draftsByAgentId[agentId] = (draftsByAgentId[agentId] ?? []).filter((annotation) => !submitted.has(annotation));
  }

  return {
    activeAnnotations,
    add,
    addMarkdown,
    edit,
    forward,
    remove,
  };
}

function annotationSummary(annotations: readonly TextAnnotation[]): PromptPart[] {
  const paths = new Set(annotations.flatMap(item => 'path' in item ? [item.path] : []));
  const label = `${annotations.length} annotation${annotations.length === 1 ? '' : 's'}`;
  const parts: PromptPart[] = [{ type: 'text', text: paths.size ? label + ' · ' : label }];
  for (const path of paths) {
    if (parts.length > 1) parts.push({ type: 'text', text: ', ' });
    parts.push({ type: 'mention', kind: 'file', id: path, value: path, label: path.split('/').pop() || path });
  }
  return parts;
}

export function formatChatTextAnnotationPrompt(
  annotations: readonly TextAnnotation[],
  existingPrompt = '',
  summary = annotationSummary(annotations),
): string {
  const prompt = existingPrompt.trim();
  const annotationContext = [
    'Chat annotations:',
    '',
    ...annotations.flatMap((annotation, index) => [
      `${index + 1}. ${'path' in annotation ? annotation.path : `${capitalize(annotation.role)} message ${annotation.messageIndex + 1}`}`,
      'Selected text:',
      ...annotation.text.split('\n').map(line => 'path' in annotation ? `> ${line}` : `> ${line}`.trimEnd()),
      `Comment: ${annotation.comment}`,
      ...(index === annotations.length - 1 ? [] : ['']),
    ]),
  ].join('\n').replace(/<\/?context>/gi, tag => tag.startsWith('</') ? '&lt;/context&gt;' : '&lt;context&gt;');
  const visiblePrompt = [
    prompt,
    promptContentText(summary),
  ].filter(Boolean).join('\n\n');
  return `<context>\n${annotationContext}\n</context>\n${visiblePrompt}`;
}

function capitalize(value: string): string {
  return value ? `${value[0]!.toUpperCase()}${value.slice(1)}` : 'Unknown';
}
