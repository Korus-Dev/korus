import { pricingBaselineDate, type PricingHistory } from '../../schema';

type Model = PricingHistory['openai'][string];
type Event = Model['cost'][number];

function model(event: Omit<Event, 'date' | 'source'>): Model {
  return {
    metadata: { source: { path: 'fixture.toml', urls: [] } },
    cost: [{
      ...event,
      date: pricingBaselineDate,
      source: { revision: 'a'.repeat(40), blobSha: 'b'.repeat(40), collectedAt: pricingBaselineDate },
    }],
  };
}

/** Fixed inputs for pricing behavior tests, independent of the bundled catalog. */
export function createPricingTestHistory(): PricingHistory {
  return {
    openai: {
      'tier-model': model({
        availability: 'priced',
        serviceTiers: ['priority', 'ultrafast'],
        rates: {
          text: { input: { unit: 'token', price: 2, cache: { read: 0.1 } }, output: { unit: 'token', price: 10 } },
          multipliers: [
            { when: { service_tier: { equals: 'priority' } }, factor: { text: 2 } },
            { when: { service_tier: { equals: 'ultrafast' } }, factor: { text: 6 } },
          ],
        },
      }),
      'context-model': model({
        availability: 'priced',
        serviceTiers: ['priority'],
        rates: {
          text: {
            input: { unit: 'token', price: 2, cache: { read: 0.2 },
              overrides: [{ when: { context: { gt: 272000 } }, price: 4, cache: { read: 0.4 } }] },
            output: { unit: 'token', price: 10, overrides: [{ when: { context: { gt: 272000 } }, price: 15 }] },
          },
          multipliers: [{ when: { service_tier: { equals: 'priority' } }, factor: { text: 2 } }],
        },
      }),
      'mode-model': model({
        availability: 'priced',
        serviceTiers: ['flex'],
        rates: { text: { input: { unit: 'token', price: 1 }, output: { unit: 'token', price: 4 } } },
        modes: {
          fast: { service_tier: 'priority',
            cost: { text: { input: { unit: 'token', price: 2, cache: { read: 0.5 } }, output: { unit: 'token', price: 8 } } } },
        },
      }),
      'free-model': model({ availability: 'priced', rates: { text: { input: { unit: 'token', price: 0 }, output: { unit: 'token', price: 0 } } } }),
      'unpriced-model': model({ availability: 'unpriced' }),
    },
    anthropic: {
      'cache-model': model({
        availability: 'priced',
        rates: {
          text: { input: { unit: 'token', price: 3, cache: { read: 0.3, write: { '5m': 3.75, '1h': 6 } } },
            output: { unit: 'token', price: 15 } },
          multipliers: [{ when: { region: { equals: 'us' } }, factor: { text: 1.1 } }],
        },
      }),
      'fast-cache-model': model({
        availability: 'priced',
        serviceTiers: ['fast'],
        modes: { fast: {} },
        rates: {
          text: { input: { unit: 'token', price: 4, cache: { read: 0.2, write: { '5m': 5 } } }, output: { unit: 'token', price: 20 } },
          multipliers: [{ when: { service_tier: { equals: 'fast' } }, factor: { text: 2 } }],
        },
      }),
    },
    google: {
      'flex-model': model({
        availability: 'priced',
        serviceTiers: ['flex'],
        rates: {
          text: {
            input: { unit: 'token', price: 1.25, cache: { read: 0.125 },
              overrides: [{ when: { context: { gt: 200000 } }, price: 2.5, cache: { read: 0.25 } }] },
            output: { unit: 'token', price: 10, overrides: [{ when: { context: { gt: 200000 } }, price: 15 }] },
          },
          multipliers: [{
            when: { service_tier: { equals: 'flex' } },
            factor: { text: { input: { price: 0.5 }, output: { price: 0.5 } } },
          }],
        },
      }),
      'reconciled-model': model({
        availability: 'priced',
        rates: { text: { input: { unit: 'token', price: 3, cache: { read: 0.15 } }, output: { unit: 'token', price: 15 } } },
      }),
    },
  };
}
