import { ProviderDriverRpc } from '../driver-rpc';
import { expect, it, vi } from 'vitest';
import { AppBackendServer } from '../server';
import { createTestSnapshot } from './server-test-fixtures';
import { scriptedDriver } from './support/scripted-driver';

it('saves and queues a Design review together, including when a failed admission is retried', async () => {
  const snapshot = createTestSnapshot();
  const agent = { id: 'designer', teamId: snapshot.teams[0].id, provider: 'codex' as const, folder: '/tmp', name: 'Designer', status: { type: 'idle' as const }, createdAt: '', updatedAt: '' };
  snapshot.agents.push(agent);
  snapshot.teams[0].agentIds.push(agent.id);
  let savedSnapshot: typeof snapshot | undefined;
  const server = new AppBackendServer({ snapshot, version: 'test', saveSnapshot: async (state) => { savedSnapshot = structuredClone(state); } });
  const request = (input: unknown) => server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'agent/design', params: { agentId: agent.id, input } });
  const saved = () => snapshot.agents.find(item => item.id === agent.id)!.designWorkspaces![0]!.document!;
  try {
    await request({ type: 'open' });
    await request({ type: 'create', content: { title: 'App', css: '', comments: [], artboards: [
      { id: 'desktop', title: 'Desktop', width: 800, height: 600, root: { id: 'page', tag: 'main', children: [{ id: 'headline', tag: 'h1', text: 'Hello' }] } },
      { id: 'mobile', title: 'Mobile', width: 400, height: 600, root: { id: 'phone', tag: 'main' } },
    ] } });
    const input = {
      type: 'commentBatch', designId: saved().id, expectedRevision: 1, submissionId: '63f7242e-f283-455f-9ab4-e93d2d0e3c62',
      entries: [
        { artboardId: 'desktop', nodeId: 'headline', text: 'Shorten this headline.' },
        { artboardId: 'mobile', nodeId: 'phone', text: 'Increase the margins.' },
      ],
    };
    await expect(request({ ...input, expectedRevision: 0 })).rejects.toThrow(/stale/i);
    await expect(request({ ...input, entries: [...input.entries, { artboardId: 'desktop', nodeId: 'phone', text: 'Wrong screen' }] })).rejects.toThrow(/phone/i);
    expect(saved()).toMatchObject({ revision: 1, content: { comments: [] } });
    const connection = snapshot.providerConnections!.find(item => item.provider === 'codex')!;
    connection.connected = false;
    await expect(request(input)).rejects.toThrow(/engine is not connected/i);
    expect(saved()).toMatchObject({ revision: 2, content: { comments: [
      { nodeId: 'headline', text: 'Shorten this headline.', revision: 2 },
      { nodeId: 'phone', text: 'Increase the margins.', revision: 2 },
    ] } });
    expect(snapshot.queuedPrompts ?? []).toHaveLength(0);
    connection.connected = true;
    snapshot.agents.find(item => item.id === agent.id)!.status = { type: 'working' };
    await Promise.all([request(input), request(input)]);
    expect(saved().revision).toBe(2);
    expect(saved().content.comments).toHaveLength(2);
    expect(snapshot.queuedPrompts).toHaveLength(1);
    const followup = snapshot.queuedPrompts![0]!.text;
    const context = JSON.parse(followup.match(/<context>\n([\s\S]*?)\n<\/context>$/u)![1]!);
    expect(context).toMatchObject({ documentId: saved().id, revision: 2, comments: input.entries });
    const reloaded = { ...savedSnapshot!, queuedPrompts: [] };
    const restarted = new AppBackendServer({ snapshot: reloaded, version: 'test' });
    try {
      const result = await restarted.handleMessage({ jsonrpc: '2.0', id: 1, method: 'agent/design', params: { agentId: agent.id, input } });
      expect(result).toMatchObject({ result: { workspace: { document: { revision: 2 } } } });
      expect(reloaded.queuedPrompts).toHaveLength(0);
    } finally { await restarted.close(); }
  } finally { await server.close(); }
});

it('routes Design edits to their owning daemon, validates requests and publishes saved state', async () => {
  const snapshot = createTestSnapshot();
  snapshot.agents.push({ id: 'designer', teamId: snapshot.teams[0].id, provider: 'codex', folder: '/tmp', name: 'Designer', status: { type: 'idle' }, createdAt: '', updatedAt: '' });
  snapshot.teams[0].agentIds.push('designer');
  const saveSnapshot = vi.fn().mockResolvedValue(undefined);
  const { driver, sentPrompts, respondOnce } = scriptedDriver('codex');
  // Prompts since the last checkpoint.
  let checkpoint = 0;
  const prompts = () => sentPrompts().slice(checkpoint);
  const driverRpc = new ProviderDriverRpc(new Map([['codex', driver]]));
  const server = new AppBackendServer({ snapshot, version: 'test', saveSnapshot, driverRpc });
  const request = (input: unknown, agentId = 'designer') => server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'agent/design', params: { agentId, input } });
  try {
    const attachments = [{ type: 'image', path: '/tmp/reference.png', name: 'reference.png', mimeType: 'image/png' }];
    expect(await request({ type: 'open', prompt: 'Recreate this screen', attachments })).toMatchObject({ result: { workspace: { isOpen: true, document: null } } });
    await vi.waitFor(() => expect(prompts()).toHaveLength(1));
    expect(prompts()[0]!.prompt).toContain('Design Recreate this screen');
    expect(prompts()[0]!.options).toMatchObject({ attachments });
    checkpoint = sentPrompts().length;
    snapshot.agents.find(agent => agent.id === 'designer')!.status = { type: 'idle' };
    expect(await request({ type: 'create', content: { title: 'App', css: '', comments: [], artboards: [{ id: 'desktop', title: 'Desktop', width: 800, height: 600, root: { id: 'hello', tag: 'h1', text: 'Hello' } }] } })).toMatchObject({ result: { workspace: { document: { revision: 1 } } } });
    expect(await request({ type: 'edit', expectedRevision: 1, edits: [{ type: 'text', nodeId: 'hello', text: 'Saved' }] })).toMatchObject({ result: { workspace: { document: { revision: 2 } } } });
    expect(saveSnapshot).toHaveBeenCalled();
    expect(await request({ type: 'read' })).toMatchObject({ result: { workspace: { document: { content: { artboards: [{ root: { text: 'Saved' } }] } } } } });
    await request({ type: 'comment', expectedRevision: 2, nodeId: 'hello', text: 'Keep this headline.' });
    await vi.waitFor(() => expect(prompts()).toHaveLength(1));
    const prompt = prompts()[0]!.prompt as string;
    expect(prompt.split('<context>')[0].trim()).toBe('Design Keep this headline.');
    expect(prompt).toContain('\"nodeId\":\"hello\"');
    expect(prompt).toContain('\"revision\":3');
    snapshot.agents.find(agent => agent.id === 'designer')!.status = { type: 'idle' };
    await expect(request({ type: 'implement', expectedRevision: 2, artboardId: 'desktop' })).rejects.toThrow('Stale');
    await expect(request({ type: 'implement', expectedRevision: 3, artboardId: 'missing' })).rejects.toThrow();
    expect(prompts()).toHaveLength(1);
    const implemented = await request({ type: 'implement', expectedRevision: 3, artboardId: 'desktop' });
    expect(implemented).toMatchObject({ result: { workspace: { selectedArtboardId: 'desktop', document: { revision: 4 } } } });
    expect(snapshot.agents.find(agent => agent.id === 'designer')!.designWorkspaces![0]!.document!.content.chosenArtboardId).toBeUndefined();
    await vi.waitFor(() => expect(prompts()).toHaveLength(2));
    const implementation = prompts()[1]!.prompt as string;
    expect(implementation).toContain('Implement the selected design');
    const handoffContext = implementation.match(/<context>\n([\s\S]*?)\n<\/context>$/u);
    expect(handoffContext).not.toBeNull();
    expect(JSON.parse(handoffContext![1]!)).toMatchObject({ artboardId: 'desktop', revision: 4 });
    expect(implementation).toContain('Saved');
    expect(implementation).toContain('Keep this headline.');
    expect(implementation).toContain('Do not commit, push or deploy');
    snapshot.agents.find(agent => agent.id === 'designer')!.status = { type: 'idle' };
    respondOnce('sendPrompt', () => { throw new Error('Provider rejected coding request'); });
    await expect(request({ type: 'implement', expectedRevision: 4, artboardId: 'desktop' })).rejects.toThrow('Provider rejected coding request');
    await expect(request({ type: 'edit', expectedRevision: 1, edits: [{ type: 'text', nodeId: 'hello', text: 'Stale' }] })).rejects.toThrow('Stale');
    await expect(request({ type: 'unknown' })).rejects.toThrow();
    expect(await request({ type: 'open' }, 'missing')).toHaveProperty('error');
  } finally { await server.close(); }
});
