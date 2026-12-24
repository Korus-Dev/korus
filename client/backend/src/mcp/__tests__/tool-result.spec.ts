import { describe, expect, it } from 'vitest';
import { errorToolResult, structuredToolResult } from '../tool-result';

describe('MCP tool results', () => {
  it('returns the same object to text-only and structured clients for primitive results', () => {
    expect(structuredToolResult('Status updated')).toStrictEqual({
      content: [{ type: 'text', text: '{"result":"Status updated"}' }],
      structuredContent: { result: 'Status updated' },
      isError: false,
    });
  });

  it('returns model-readable text for errors without structuredContent', () => {
    expect(errorToolResult('Sender not registered')).toStrictEqual({
      content: [
        {
          type: 'text',
          text: 'Sender not registered',
        },
      ],
      isError: true,
    });
  });
});
