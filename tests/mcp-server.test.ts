import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import { createWhiteboxMcpServer } from '../src/mcp/server.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whitebox-mcp-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

describe('P5: Shared MCP Server over InMemoryTransport', () => {
  it('lists all whitebox tools and initializes + inspects a workspace session via JSON-RPC', async () => {
    const ws = await makeTempWorkspace();
    const server = createWhiteboxMcpServer({ workspaceRoot: ws });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    const received: Array<Record<string, unknown>> = [];
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();

    clientTransport.onmessage = (msg) => {
      const record = msg as unknown as Record<string, unknown>;
      received.push(record);
      if (typeof record.id === 'number' && pending.has(record.id)) {
        pending.get(record.id)!(record);
        pending.delete(record.id);
      }
    };

    const sendRequest = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timeout waiting for MCP response to ${method}`)),
          4000
        );
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        void clientTransport.send({
          jsonrpc: '2.0',
          id,
          method,
          params,
        } as never);
      });

    await server.connect(serverTransport);
    await clientTransport.start();

    const initRes = await sendRequest(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'vitest-client', version: '1.0.0' },
    });
    expect(initRes.result).toBeDefined();

    await clientTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    } as never);

    const listRes = await sendRequest(2, 'tools/list');
    const listedTools =
      (listRes.result as { tools: Array<{ name: string; inputSchema?: unknown }> }).tools ?? [];
    const tools = listedTools.map((t) => t.name);
    const optionTool = listedTools.find((t) => t.name === 'whitebox_submit_candidate_options');
    expect(JSON.stringify(optionTool?.inputSchema)).not.toContain('allowAiOverride');
    expect(tools).toContain('whitebox_init');
    expect(tools).toContain('whitebox_submit_parts');
    expect(tools).toContain('whitebox_github_search');
    expect(tools).toContain('whitebox_verify');

    const callInitRes = await sendRequest(3, 'tools/call', {
      name: 'whitebox_init',
      arguments: { workspaceRoot: ws },
    });
    const initText = (
      (callInitRes.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    );
    expect(initText).toContain('CLARIFYING');

    await clientTransport.close();
    await serverTransport.close();
    expect(received.length).toBeGreaterThanOrEqual(3);
  });
});
