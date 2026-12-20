/** Native transcript fixtures use the same neutral session envelope the engine emits. */
export async function installTranscriptFixtures(page) {
  await page.addInitScript(() => {
    window.nativeConversationFixture = message => {
      const owner = message.agent;
      const session = owner?.providerSession;
      const conversationId = session?.conversationId ?? session?.threadId ?? session?.sessionId ?? owner?.id ?? 'fixture';
      const agent = owner && session ? { ...owner, providerSession: { ...session, conversationId } } : owner;
      const frame = message.frame;
      if (!frame) return { ...message, agent };
      const snapshot = frame.payload.snapshot;
      const state = snapshot.state ?? {
        messages: [], turns: [], busy: false, activeTurnId: null, requests: [], error: null,
        title: null, goal: null, contextUsage: null, plan: null, ...snapshot,
      };
      return { ...message, agent, frame: {
        type: 'conversation.sessionSnapshot', agentId: frame.agentId ?? owner?.id,
        provider: frame.provider ?? owner?.provider ?? 'codex',
        payload: { conversation: frame.payload.conversation ?? conversationId, epoch: frame.payload.epoch ?? 'fixture',
          snapshot: { revision: snapshot.revision ?? 1, state } },
      } };
    };
  });
}
