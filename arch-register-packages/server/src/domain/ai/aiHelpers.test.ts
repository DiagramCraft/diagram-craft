import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAiConfigInput,
  buildConversationAutoTitle,
  createAiConfigResponse,
  extractUserTextContent,
  parseAiChatMessagesFromUnknown,
  parseExtractResponse,
  parseDiagramExtractResponse,
  findBestEntityMatch,
  mergeChunkExtractions
} from './aiHelpers';
import { AiConfigDbResult } from './db/aiDatabase';

beforeEach(() => {
  process.env['AI_ENCRYPTION_KEY'] = 'test-encryption-key';
});

afterEach(() => {
  delete process.env['AI_ENCRYPTION_KEY'];
});

const now = new Date('2026-06-07T10:00:00.000Z');

const config: AiConfigDbResult = {
  workspace: 'default',
  provider: 'openai',
  api_key_enc: 'encrypted-key',
  base_url: 'http://localhost:1234/v1',
  model: 'gpt-test',
  temperature: 0.3,
  system_prompt: 'Be concise',
  enabled: true,
  created_at: now,
  updated_at: now
};

describe('ai chat route helpers', () => {
  it('accepts TanStack model and UI messages and rejects malformed messages', () => {
    expect(
      parseAiChatMessagesFromUnknown([
        { role: 'user', content: 'hello' },
        {
          id: 'message-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'Hi' }]
        }
      ])
    ).toHaveLength(2);

    expect(() =>
      parseAiChatMessagesFromUnknown([{ role: 'user', content: { unsupported: true } }])
    ).toThrow('Invalid AI chat messages');
  });

  it('accepts the AG-UI messages emitted by the upgraded TanStack client', () => {
    expect(
      parseAiChatMessagesFromUnknown([
        {
          id: 'user-1',
          role: 'user',
          content: [{ type: 'text', text: 'hello from the browser' }]
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'create_entity', arguments: '{"name":"A"}' }
            }
          ]
        },
        { id: 'reasoning-1', role: 'reasoning', content: 'thinking' },
        { id: 'tool-1', role: 'tool', toolCallId: 'call-1', content: 'created' }
      ])
    ).toHaveLength(4);
  });

  it('extracts text content from string, array, and parts-based messages', () => {
    expect(extractUserTextContent({ content: 'hello world' })).toBe('hello world');
    expect(
      extractUserTextContent({
        content: [
          { type: 'text', content: 'hello ' },
          { type: 'image', content: 'ignored' },
          { type: 'text', content: 'world' }
        ]
      })
    ).toBe('hello world');
    expect(
      extractUserTextContent({
        parts: [
          { type: 'text', content: 'part 1 ' },
          { type: 'tool-call', content: 'ignored' },
          { type: 'text', content: 'part 2' }
        ]
      })
    ).toBe('part 1 part 2');
    expect(
      extractUserTextContent({
        content: [{ type: 'text', text: 'AG-UI text' }]
      })
    ).toBe('AG-UI text');
  });

  it('builds conversation auto titles with truncation', () => {
    expect(buildConversationAutoTitle('Short title')).toBe('Short title');
    expect(
      buildConversationAutoTitle(
        'This is a deliberately long conversation title that should truncate'
      )
    ).toBe('This is a deliberately long conversation title ...');
  });

  it('shapes AI config responses and default empty config responses', () => {
    expect(createAiConfigResponse(config)).toEqual({
      workspace: 'default',
      provider: 'openai',
      base_url: 'http://localhost:1234/v1',
      model: 'gpt-test',
      temperature: 0.3,
      system_prompt: 'Be concise',
      enabled: true,
      has_api_key: true,
      created_at: now.toISOString(),
      updated_at: now.toISOString()
    });
  });

  it('builds AI config update inputs from validated request bodies', () => {
    expect(
      buildAiConfigInput({
        provider: 'openai',
        api_key: 'plain-key',
        model: 'gpt-4.1',
        base_url: 'http://localhost:9999/v1',
        temperature: 0.6,
        system_prompt: 'Focus on architecture.',
        enabled: true
      })
    ).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      base_url: 'http://localhost:9999/v1',
      temperature: 0.6,
      system_prompt: 'Focus on architecture.',
      enabled: true
    });
    expect(buildAiConfigInput({ api_key: 'plain-key' }).api_key_enc).toMatch(/^v1:/);

    expect(buildAiConfigInput({ api_key: '' })).toEqual({ api_key_enc: null });

    expect(buildAiConfigInput({ model: '', base_url: '', system_prompt: '' })).toEqual({
      model: null,
      base_url: null,
      system_prompt: null
    });
  });

  it('rejects new API key writes when encryption is not configured', () => {
    delete process.env['AI_ENCRYPTION_KEY'];

    expect(() => buildAiConfigInput({ api_key: 'plain-key' })).toThrowError(
      'AI_ENCRYPTION_KEY is required'
    );
  });

  it('rejects invalid AI config inputs', () => {
    expect(() => buildAiConfigInput(undefined)).toThrowError('Request body is required');
    expect(() => buildAiConfigInput({ provider: 'other' })).toThrowError(
      'provider must be "openrouter" or "openai"'
    );
    expect(() => buildAiConfigInput({ temperature: 3 })).toThrowError(
      'temperature must be a number between 0 and 2'
    );
    expect(() => buildAiConfigInput({ enabled: 'yes' })).toThrowError('enabled must be a boolean');
  });

  it('parses extraction responses and falls back to raw output', () => {
    expect(
      parseExtractResponse('prefix [{"name":"Billing API","schema_id":"schema-api"}] suffix')
    ).toEqual({
      entities: [{ name: 'Billing API', schema_id: 'schema-api' }]
    });
    expect(parseExtractResponse('not json')).toEqual({
      entities: [],
      raw: 'not json'
    });
    expect(parseExtractResponse('[{"name":3,"schema_id":"schema-api"}]')).toEqual({
      entities: [],
      raw: '[{"name":3,"schema_id":"schema-api"}]'
    });
  });
});

describe('parseDiagramExtractResponse', () => {
  const json = JSON.stringify({
    nodes: [
      { id: 'a', label: 'API', schema_id: 's1', confidence: 0.9 },
      { id: 'a', label: 'Duplicate' },
      { id: 'b', label: 'DB', schema_id: 'bogus', type: 'Datastore' }
    ],
    edges: [
      { source: 'a', target: 'b', direction: 'forward', relation_schema_id: 'r1' },
      { source: 'a', target: 'zzz' },
      { source: 'a', target: 'a' }
    ]
  });

  it('drops duplicate nodes, unknown schema ids and dangling edges', () => {
    const r = parseDiagramExtractResponse(`text ${json} text`, new Set(['s1']), new Set(['r1']));
    expect(r.nodes.map(n => n.tempId)).toEqual(['a', 'b']);
    expect(r.nodes[1]!.schemaId).toBeNull();
    expect(r.edges).toHaveLength(1);
    expect(r.edges[0]!.relationSchemaId).toBe('r1');
  });

  it('returns raw on invalid output', () => {
    const r = parseDiagramExtractResponse('nope', new Set(), new Set());
    expect(r.nodes).toEqual([]);
    expect(r.raw).toBe('nope');
  });
});

describe('findBestEntityMatch', () => {
  it('matches exact and near names, ignores weak ones', () => {
    const es = [
      { id: '1', name: 'Payment Service' },
      { id: '2', name: 'Orders' }
    ];
    expect(findBestEntityMatch('payment-service', es)?.entityId).toBe('1');
    expect(findBestEntityMatch('Payment Servce', es)?.entityId).toBe('1');
    expect(findBestEntityMatch('Inventory', es)).toBeNull();
  });
});

describe('mergeChunkExtractions', () => {
  const node = (tempId: string, label: string) => ({
    tempId,
    label,
    schemaId: null,
    group: null,
    technology: null,
    confidence: 0.9,
    evidence: '',
    typeName: null
  });
  const edge = (s: string, t: string) => ({
    sourceTempId: s,
    targetTempId: t,
    label: null,
    direction: 'forward' as const,
    relationSchemaId: null,
    confidence: 0.9,
    evidence: ''
  });

  it('collapses nodes with the same label and remaps edges', () => {
    const merged = mergeChunkExtractions([
      { nodes: [node('n1', 'CRM'), node('n2', 'ERP')], edges: [edge('n1', 'n2')] },
      {
        nodes: [node('n1', 'crm'), node('n2', 'Billing')],
        edges: [edge('n1', 'n2'), edge('n2', 'n1')]
      }
    ]);
    expect(merged.nodes.map(n => n.label)).toEqual(['CRM', 'ERP', 'Billing']);
    expect(merged.edges.map(e => [e.sourceTempId, e.targetTempId])).toEqual([
      ['c0-n1', 'c0-n2'],
      ['c0-n1', 'c1-n2'],
      ['c1-n2', 'c0-n1']
    ]);
  });

  it('drops edges that collapse into self-loops and duplicates', () => {
    const merged = mergeChunkExtractions([
      { nodes: [node('a', 'X'), node('b', 'X')], edges: [edge('a', 'b')] }
    ]);
    expect(merged.nodes).toHaveLength(1);
    expect(merged.edges).toHaveLength(0);
  });
});
