import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { enabledAgentProviders } from '@workspace/core/agent-providers';
import { backendMethods } from '@workspace/core/backend-protocol/methods';
import type { Agent, AppSnapshot } from '@workspace/core/contracts';
import { instructions, response } from '@workspace/core/pilot-schema';
import type { PilotCall } from '@workspace/core/pilot';
import { defaultProviderCapabilities } from '@workspace/core/provider-capabilities';

const schema = z.toJSONSchema(response, { target: 'draft-7' });

type Request = (agent: Agent, method: string, params: unknown) => Promise<unknown>;

export class Pilot {
  private readonly jobs = new Map<string, Agent>();

  async cancel(id: string, request: Request) {
    const agent = this.jobs.get(id);
    if (agent) {
      this.jobs.delete(id);
      await request(agent, backendMethods.driverTextCancel, { agent, generationId: id });
    }
  }

  async interpret(snapshot: AppSnapshot, id: string, prompt: string, request: Request): Promise<PilotCall[]> {
    if (this.jobs.has(id) || prompt.length > 128000) throw new Error('Duplicate or oversized Pilot request.');
    const providers = enabledAgentProviders(snapshot).filter(provider => {
      const capabilities = defaultProviderCapabilities(provider);
      return capabilities.textGeneration && capabilities.structuredOutput;
    });
    const provider = providers.find(item => item === snapshot.general.preferredProviders?.local) ?? providers[0];
    if (!provider) throw new Error('Connect an engine with structured output in Settings to use Pilot.');
    // The harness caches contexts by ID. Reuse one per engine, with independent ephemeral generations.
    const agent: Agent = { id: 'pilot-' + provider, name: null, folder: null, provider, status: { type: 'idle' }, createdAt: '', updatedAt: '' };
    this.jobs.set(id, agent);
    let cwd;
    try {
      cwd = await mkdtemp(join(tmpdir(), 'pilot-'));
      if (this.jobs.get(id) !== agent) throw new Error('Cancelled.');
      const result = await request(agent, backendMethods.driverTextGenerate, {
        agent, prompt, complexity: 'normal', generationId: id, cwd, developerInstructions: instructions, outputSchema: schema,
      });
      const output = z.object({ text: z.string() }).safeParse(result);
      let value: unknown;
      try { if (output.success) value = JSON.parse(output.data.text); }
      catch { throw new Error('The engine returned an invalid Pilot response.'); }
      const parsed = response.safeParse(value);
      if (!parsed.success) throw new Error('Pilot could not interpret that request. Try rephrasing it.');
      return parsed.data.calls;
    } finally {
      if (this.jobs.get(id) === agent) this.jobs.delete(id);
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  }
}
