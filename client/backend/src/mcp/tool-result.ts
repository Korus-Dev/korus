import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export function structuredToolResult(data: unknown): CallToolResult {
  const structuredContent = toStructuredContent(data);
  return {
    // Some MCP clients only forward text blocks to the model.
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: false,
  };
}

export function errorToolResult(message: string): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: message,
      },
    ],
    isError: true,
  };
}

function toStructuredContent(data: unknown): Record<string, unknown> {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }

  return {
    result: data ?? null,
  };
}
