<template>
  <div class="design-review-bar">
    <div v-if="reviewCommentDraft || (reviewOpen && reviewDrafts.length)" class="design-review-bar__comment">
      <form v-if="reviewCommentDraft" class="design-review-bar__review-comment" :aria-label="t('design.commentOn', { title: reviewCommentDraft.targetTitle })" @submit.prevent="saveReviewDraft">
        <strong>{{ t('design.commentOn', { title: reviewCommentDraft.targetTitle }) }}</strong>
        <small>{{ reviewCommentDraft.boardTitle }}</small>
        <ul v-if="reviewComments.length" class="design-review-bar__comments"><li v-for="item in reviewComments" :key="item.id">{{ item.text }}</li></ul>
        <textarea ref="reviewCommentInput" v-model="reviewCommentDraft.text" :aria-label="t('design.proposalComment')" :placeholder="t('design.commentPlaceholder')" maxlength="4000" rows="3" :disabled="disabled" />
        <div class="design-review-bar__form-actions">
          <button v-if="reviewCommentDraft.nodeId !== wholeReviewTarget.nodeId" class="app-button app-button--tertiary agent-ui-interactive" type="button" :disabled="disabled" @click="retargetReviewDraft(wholeReviewTarget)">{{ t('design.wholeArtboard') }}</button>
          <button v-if="reviewCommentDraft.nodeId !== selectedReviewTarget.nodeId && selectedReviewTarget.nodeId !== wholeReviewTarget.nodeId" class="app-button app-button--tertiary agent-ui-interactive" type="button" :disabled="disabled" @click="retargetReviewDraft(selectedReviewTarget)">{{ t('design.useCurrentSelection') }}</button>
          <button class="app-button app-button--tertiary agent-ui-interactive" type="button" :disabled="disabled" @click="reviewCommentDraft = undefined">{{ t('common.cancel') }}</button>
          <button data-variant="primary" data-appearance="solid" class="app-button app-button--primary agent-ui-interactive" type="submit" :disabled="disabled || !reviewCommentDraft.text.trim()">{{ t(reviewDrafts.some(draft => draft.id === reviewCommentDraft?.id) ? 'design.saveComment' : 'design.addComment') }}</button>
        </div>
      </form>
      <section v-else-if="reviewDrafts.length" class="design-review-bar__review-comment" :aria-label="t('design.pendingReview')">
        <ul class="design-review-bar__review-list">
          <li v-for="draft in reviewDrafts" :key="draft.id">
            <div>
              <strong>{{ draft.boardTitle }} · {{ draft.targetTitle }}</strong>
              <p>{{ draft.text }}</p>
              <small v-if="!hasReviewTarget(draft)">{{ t('design.reviewTargetMissing') }}</small>
            </div>
            <button class="app-button app-button--tertiary agent-ui-interactive" type="button" :aria-label="t('design.editComment')" :disabled="disabled" @click="beginComment(draft)">{{ t('design.edit') }}</button>
            <button class="app-button app-button--tertiary agent-ui-interactive" type="button" :aria-label="t('design.removeComment')" :disabled="disabled" @click="removeReviewDraft(draft.id)">{{ t('design.removeDraft') }}</button>
          </li>
        </ul>
        <template v-if="reviewStale">
          <p>{{ t('design.reviewRevisionChanged') }}</p>
          <div class="design-review-bar__form-actions">
            <button class="app-button app-button--secondary agent-ui-interactive" type="button" :disabled="disabled || reviewMissingTarget" @click="reviewLatestRevision">{{ t('design.reviewLatestRevision') }}</button>
          </div>
        </template>
        <div class="design-review-bar__form-actions">
          <button data-variant="primary" data-appearance="solid" class="app-button app-button--primary agent-ui-interactive" type="button" :disabled="disabled || (!reviewRequest && (reviewStale || reviewMissingTarget))" @click="sendReviewComments">{{ t(reviewDrafts.length === 1 ? 'design.sendOneComment' : 'design.sendComments', { count: reviewDrafts.length }) }}</button>
        </div>
      </section>
    </div>
    <div class="design-review-bar__summary">
      <strong :title="board.title">{{ board.title }}</strong>
    </div>
    <div class="design-review-bar__actions">
      <button data-variant="primary" class="app-button app-button--secondary agent-ui-interactive" type="button" :aria-label="t('design.reviewComment')" :title="t('design.reviewComment')" :disabled="disabled || !!reviewCommentDraft" @click="beginComment()"><MessageCircleIcon />{{ t('design.commentAction') }}</button>
      <button v-if="reviewDrafts.length" class="app-button app-button--tertiary agent-ui-interactive" type="button" :aria-expanded="reviewOpen" :disabled="disabled || !!reviewCommentDraft" @click="reviewOpen = !reviewOpen">{{ t(reviewDrafts.length === 1 ? 'design.pendingComment' : 'design.pendingComments', { count: reviewDrafts.length }) }}</button>
      <button data-variant="primary" data-appearance="solid" class="app-button app-button--primary agent-ui-interactive" type="button" data-action="build" :disabled="disabled || !!reviewCommentDraft" @click="emit('build')"><CodeIcon />{{ t('design.buildThis') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { designNodes, type DesignArtboard, type DesignDocument, type DesignNode, type DesignRequest, type DesignReviewEntry } from '@workspace/core/design';
import { translate as t } from '../i18n';
import { CodeIcon, MessageCircleIcon } from '../shared/icons/app-icons';
const props = defineProps<{
  board: DesignArtboard;
  document: DesignDocument;
  selected?: DesignNode;
  disabled: boolean;
  submit: (request: DesignRequest) => Promise<boolean>;
}>();
const emit = defineEmits<{ build: [] }>();

const reviewCommentInput = ref<HTMLTextAreaElement>();
type ReviewTarget = Omit<DesignReviewEntry, 'text'> & { boardTitle: string; targetTitle: string };
type ReviewDraft = ReviewTarget & { id: string; revision: number; text: string };
const reviewCommentDraft = ref<ReviewDraft>();
const reviewDrafts = ref<ReviewDraft[]>([]);
const reviewOpen = ref(false);
const reviewRevision = ref<number>();
const reviewRequest = ref<Extract<DesignRequest, { type: 'commentBatch' }>>();
const reviewComments = computed(() => props.document.content.comments.filter(item => item.nodeId === reviewCommentDraft.value?.nodeId));
const wholeReviewTarget = computed<ReviewTarget>(() => {
  const artboard = props.document.content.artboards.find(item => item.id === reviewCommentDraft.value?.artboardId) ?? props.board;
  return { artboardId: artboard.id, nodeId: artboard.root.id, boardTitle: artboard.title, targetTitle: t('design.wholeArtboard') };
});
const selectedReviewTarget = computed<ReviewTarget>(() => {
  const node = props.selected;
  const isComponent = node && node.id !== props.board.root.id;
  return {
    artboardId: props.board.id, nodeId: isComponent ? node.id : props.board.root.id, boardTitle: props.board.title,
    targetTitle: isComponent ? (node.attributes?.['aria-label'] || node.text?.trim() || node.id).slice(0, 80) : t('design.wholeArtboard'),
  };
});
const reviewStale = computed(() => reviewRevision.value !== undefined && reviewRevision.value !== props.document.revision
  && !props.document.reviewSubmissions?.[reviewRequest.value?.submissionId ?? '']);
const reviewMissingTarget = computed(() => reviewDrafts.value.some(draft => !hasReviewTarget(draft)));
async function beginComment(draft?: ReviewDraft) {
  if (props.disabled) return;
  reviewOpen.value = true;
  reviewCommentDraft.value = draft ? { ...draft } : { ...selectedReviewTarget.value, id: crypto.randomUUID(), revision: props.document.revision, text: '' };
  await nextTick(); reviewCommentInput.value?.focus();
}
function retargetReviewDraft(target: ReviewTarget) {
  if (reviewCommentDraft.value) Object.assign(reviewCommentDraft.value, target);
}
function hasReviewTarget(target: ReviewTarget): boolean {
  const content = props.document.content;
  const artboard = content.artboards.find(item => item.id === target.artboardId);
  return !!(artboard && designNodes({ ...content, artboards: [artboard] }).some(node => node.id === target.nodeId));
}
function saveReviewDraft() {
  const draft = reviewCommentDraft.value;
  if (!draft || props.disabled || !draft.text.trim()) return;
  const index = reviewDrafts.value.findIndex(item => item.id === draft.id);
  if (index < 0) reviewDrafts.value.push(draft);
  else reviewDrafts.value[index] = draft;
  reviewRevision.value ??= draft.revision;
  reviewRequest.value = undefined;
  reviewCommentDraft.value = undefined;
}
function removeReviewDraft(id: string) {
  reviewDrafts.value = reviewDrafts.value.filter(draft => draft.id !== id);
  if (!reviewDrafts.value.length) { reviewRevision.value = undefined; reviewOpen.value = false; }
  reviewRequest.value = undefined;
}
function reviewLatestRevision() {
  if (reviewMissingTarget.value) return;
  reviewRevision.value = props.document.revision;
  reviewRequest.value = undefined;
}
async function sendReviewComments() {
  const document = props.document;
  const expectedRevision = reviewRevision.value;
  if (expectedRevision === undefined || props.disabled || !reviewDrafts.value.length) return;
  if (!reviewRequest.value && (reviewStale.value || reviewMissingTarget.value)) return;
  reviewRequest.value ??= {
    type: 'commentBatch', designId: document.id, expectedRevision, submissionId: crypto.randomUUID(),
    entries: reviewDrafts.value.map(({ artboardId, nodeId, text }) => ({ artboardId, nodeId, text })),
  };
  if (!await props.submit(reviewRequest.value)) return;
  reviewDrafts.value = [];
  reviewRequest.value = undefined;
  reviewRevision.value = undefined;
  reviewOpen.value = false;
}
</script>

<style scoped>
.design-review-bar {
  position: absolute;
  z-index: 2;
  bottom: var(--space-8);
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 32px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--space-12);
  padding: var(--space-6) var(--space-8);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}
.design-review-bar__summary {
  min-width: 0;
  max-width: 340px;
  font-size: var(--font-size-13);
}
.design-review-bar__comment {
  position: absolute;
  bottom: calc(100% + var(--space-2));
  left: 0;
  width: 100%;
  box-sizing: border-box;
  padding: var(--space-8);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}
.design-review-bar__summary strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--font-weight-medium);
}
.design-review-bar__actions {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  flex: none;
}
.design-review-bar__actions .app-button {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  white-space: nowrap;
}
.design-review-bar__actions svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
}

.design-review-bar__review-comment {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--font-size-13);
}
.design-review-bar__review-comment strong { font-weight: var(--font-weight-medium); }
.design-review-bar__review-comment textarea { resize: vertical; min-height: 72px; max-height: 200px; }
.design-review-bar__review-comment .design-review-bar__comments { max-height: 140px; overflow: auto; }
.design-review-bar__review-comment .design-review-bar__form-actions { justify-content: flex-end; }
.design-review-bar__review-list { display: grid; gap: var(--space-4); max-height: 210px; overflow: auto; list-style: none; margin: 0; padding: 0; }
.design-review-bar__review-list li { display: flex; align-items: start; gap: var(--space-2); }
.design-review-bar__review-list li > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.design-review-bar__review-list p { margin: var(--space-2) 0 0; white-space: pre-wrap; }
.design-review-bar__review-comment textarea,
.design-review-bar__review-comment textarea:focus-visible {
  padding: var(--space-4) 0;
  border: 0;
  border-radius: 0;
  outline: none;
  background: transparent;
  box-shadow: none;
  color: var(--color-text);
  font: inherit;
}

.design-review-bar__comments {
  margin: 0;
  padding-left: var(--space-4);
  font-size: var(--font-size-13);
}

.design-review-bar__form-actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }

@container design-canvas-controls (max-width: 420px) {
  .design-review-bar { flex-wrap: wrap; }
  .design-review-bar__summary { flex-basis: 100%; max-width: 100%; }
  .design-review-bar__actions { margin-left: auto; }
}
</style>
