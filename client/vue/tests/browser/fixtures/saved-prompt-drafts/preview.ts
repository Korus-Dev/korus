import { createApp, h } from 'vue';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import '../../../../src/styles/variables.css';
import '../../../../src/styles/theme.css';
import '../../../../src/styles/base.css';
import { i18n } from '../../../../src/i18n';
import SavedPromptDraftPicker from '../../../../src/components/SavedPromptDraftPicker.vue';

const drafts = [{ id: 'draft-1', agentId: 'agent', text: 'Show the draft in the agent sidebar', createdAt: 1 }];
createApp({ setup: () => () => h('main', { style: 'width:360px;padding:16px' }, [h(SavedPromptDraftPicker, { drafts })]) })
  .use(ElementPlus).use(i18n).mount('#app');
