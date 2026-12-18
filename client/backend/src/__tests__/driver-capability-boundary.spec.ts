import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@workspace/core/contracts';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import { ProviderDriverRpc, createProviderDriver } from '../driver-rpc';
import { scriptedDriver } from './support/scripted-driver';

const agent: Agent = { id: 'limited', name: 'Limited', folder: '/repo', provider: 'claude', status: { type: 'idle' }, createdAt: '', updatedAt: '' };

/** A provider that advertises none of what these tests probe, so the boundary itself has to refuse. */
const limited = { textGeneration: false, scopedExecution: false, conversationTitle: false, goals: false, permissionModes: [], history: false, conversationResume: false, conversationFork: false,
  steerPrompt: false, deleteTurn: false, editTurn: false, retryTurn: false, plugins: false, skills: false, conversationArchive: false, conversationDelete: false } as const;

function fixture(advertised: Record<string, unknown> = {}) {
  // Conversation summaries have no capability to withhold, so that operation is the one the harness itself refuses.
  const { driver } = scriptedDriver('claude', { capabilities: { ...limited, ...advertised }, unsupported: ['readConversationSummary'] });
  vi.spyOn(driver, 'sendPrompt'); vi.spyOn(driver, 'interrupt');
  return { driver, rpc: new ProviderDriverRpc(new Map([['claude', driver]])) };
}

describe('unified driver capability boundary', () => {
  it('selects the Antigravity host explicitly and never creates Codex as a fallback', async () => {
    const driver = createProviderDriver('antigravity');
    try {
      expect(driver.provider).toBe('antigravity');
      expect(driver.getRuntimeStatus().provider).toBe('antigravity');
    } finally { await driver.close(); }
  });
  it.each([
    [backendMethods.driverTextGenerate, { prompt: 'draft', cwd: '/repo' }],
    [backendMethods.driverConversationReplaceWithSummary, {}],
    [backendMethods.driverConversationTitleUpdate, { title: 'title' }],
    [backendMethods.driverGoalUpdate, { objective: 'ship' }],
    [backendMethods.driverGoalClear, {}],
    [backendMethods.driverPermissionModeUpdate, { mode: 'default' }],
    [backendMethods.driverConversationLoad, {}],
    [backendMethods.driverConversationHistoryLoadOlder, {}],
    [backendMethods.driverConversationsList, {}],
    [backendMethods.driverConversationResume, { target: { ref: { provider: 'claude', folder: '/repo', conversationId: 'session' } } }],
    [backendMethods.driverConversationFork, { targetAgent: { ...agent, id: 'fork' } }],
    [backendMethods.driverConversationSummaryGet, { ref: { provider: 'claude', folder: '/repo', conversationId: 'session' } }],
    [backendMethods.driverPromptSteer, { prompt: 'change course' }],
    [backendMethods.driverTurnDelete, { turnId: 'turn' }],
    [backendMethods.driverTurnEdit, { turnId: 'turn', content: 'replacement' }],
    [backendMethods.driverTurnRetry, { turnId: 'turn' }],
    [backendMethods.driverPluginsList, {}],
  ])('rejects unavailable %s instead of inventing success or sending a prompt', async (method, params) => {
    const { driver, rpc } = fixture();
    await expect(rpc.handle(method, { agent, ...params })).rejects.toThrow(/not support|unavailable/i);
    expect(driver.sendPrompt).not.toHaveBeenCalled();
    expect(driver.interrupt).not.toHaveBeenCalled();
  });

  it('validates and forwards image-only utility attachments before provider execution', async () => {
    const {driver,rpc}=fixture({ textGeneration: true });
    driver.generateText=vi.fn().mockResolvedValue({text:'ok'});
    const image=path.resolve(import.meta.dirname,'../../../electron/assets/viz/reference.png');
    const request={agent,cwd:'/repo',prompt:'Inspect',timeoutMs:null,mcpServers:[{name:'diagram_icons_job',url:'http://127.0.0.1:1234/mcp/token',enabledTools:['fetch_tech_icon']}],attachments:[{type:'image',path:image,mimeType:'image/png'}]};
    await expect(rpc.handle(backendMethods.driverTextGenerate,request)).resolves.toEqual({text:'ok'});
    expect(driver.generateText).toHaveBeenCalledWith(agent,expect.objectContaining({timeoutMs:null,attachments:request.attachments,mcpServers:request.mcpServers}));
    for(const attachments of [[{type:'file',path:image}],[{type:'image',path:'relative.png'}],[{type:'image',path:image,mimeType:'image/jpeg'}],Array(5).fill({type:'image',path:image})]) {
      await expect(rpc.handle(backendMethods.driverTextGenerate,{...request,attachments})).rejects.toThrow(/image|attachment/i);
    }
    for (const mcpServers of [ [{...request.mcpServers[0],url:'https://example.com/mcp/token'}], [{...request.mcpServers[0],enabledTools:['send-message']}], [{...request.mcpServers[0],name:'global'}], [...request.mcpServers,...request.mcpServers] ]) {
      await expect(rpc.handle(backendMethods.driverTextGenerate,{...request,mcpServers})).rejects.toThrow(/MCP/i);
    }
    expect(driver.generateText).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('returns an empty skill catalog and calls the driver only when advertised (%s)', async skills => {
    const { driver, rpc } = fixture({ skills });
    driver.listSkills = vi.fn().mockResolvedValue([]);
    await expect(rpc.handle(backendMethods.driverSkillsList, { agent })).resolves.toStrictEqual([]);
    expect(driver.listSkills).toHaveBeenCalledTimes(skills ? 1 : 0);
  });

  it('returns empty models and reports unavailable storage operations without failing agent cleanup', async () => {
    const { rpc } = fixture();
    await expect(rpc.handle(backendMethods.driverModelsList, { agent })).resolves.toStrictEqual([]);
    const closing = { ...agent, providerSession: { kind: 'claude', conversationId: 's', transport: 'stdio' } };
    for (const method of [backendMethods.driverConversationArchive, backendMethods.driverConversationDelete]) {
      await expect(rpc.handle(method, { agent: closing })).resolves.toStrictEqual({ supported: false });
    }
  });

  it('routes the chosen model, effort and plan mode to the intended conversation only', async () => {
    const { driver, sentPrompts } = scriptedDriver('cursor');
    const rpc = new ProviderDriverRpc(new Map([['cursor', driver]]));
    const options = { planMode: true, selection: { model: 'fixture-alpha', reasoningEffort: 'extra-high' } };
    try {
      for (const id of ['first', 'second']) {
        const providerSession = { kind: 'cursor', conversationId: `saved-${id}` };
        await rpc.handle(backendMethods.driverPromptSend, {
          agent: { ...agent, id, provider: 'cursor', providerSession },
          prompt: id, options: id === 'first' ? options : {},
        });
      }
      expect(sentPrompts()).toMatchObject([
        { agent: { id: 'first', providerSession: { conversationId: 'saved-first' } }, prompt: 'first', options },
        { agent: { id: 'second', providerSession: { conversationId: 'saved-second' } }, prompt: 'second' },
      ]);
      expect(sentPrompts()[1]!.options).toStrictEqual({});
    } finally { await rpc.close(); }
  });

  it('rejects an unadvertised permission mode even when the operation exists', async () => {
    const { driver, rpc } = fixture({ permissionModes: [{ id: 'default' }] });
    driver.setPermissionMode = vi.fn();
    await expect(rpc.handle(backendMethods.driverPermissionModeUpdate, { agent, mode: 'invented-mode' })).rejects.toThrow('Unsupported permission mode');
    expect(driver.setPermissionMode).not.toHaveBeenCalled();
  });
});
