import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { ReaderDatabase } from './db.js';
import { createReaderMcpServer } from './mcpServer.js';
import {
  defaultRuntimeFilePath,
  isPidAlive,
  readRuntimeDescriptor,
  type RuntimeDescriptor,
} from './runtime.js';

export interface LiveMcpTarget {
  mcpUrl: string;
  descriptor: RuntimeDescriptor;
}

export async function discoverLiveMcpTarget(
  runtimeFilePath = defaultRuntimeFilePath(),
  probeTimeoutMs = 1000
): Promise<LiveMcpTarget | null> {
  const desc = readRuntimeDescriptor(runtimeFilePath);
  if (!desc || !isPidAlive(desc.pid)) return null;

  const healthUrl = `http://${desc.host || '127.0.0.1'}:${desc.port}/api/health`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), probeTimeoutMs);
  try {
    const res = await fetch(healthUrl, { signal: ctrl.signal });
    if (!res.ok) return null;
    const payload = (await res.json()) as { ok?: boolean; app?: string };
    if (!payload?.ok || payload.app !== 'gloss') return null;
    return { mcpUrl: desc.mcpUrl, descriptor: desc };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function runBridge(): Promise<void> {
  const stdio = new StdioServerTransport();
  const live = await discoverLiveMcpTarget();

  if (live) {
    const remote = new StreamableHTTPClientTransport(new URL(live.mcpUrl));
    const pendingFromClient: JSONRPCMessage[] = [];
    let remoteReady = false;

    stdio.onmessage = (message) => {
      if (!remoteReady) {
        pendingFromClient.push(message);
        return;
      }
      void remote.send(message).catch((err) => {
        console.error('[gloss-mcp] failed to forward message to Gloss:', err);
      });
    };

    remote.onmessage = (message) => {
      void stdio.send(message).catch((err) => {
        console.error('[gloss-mcp] failed to write response to stdio:', err);
      });
    };

    remote.onerror = (err) => {
      console.error('[gloss-mcp] upstream error:', err);
    };

    stdio.onclose = () => {
      void remote.close().catch(() => {});
    };

    remote.onclose = () => {
      void stdio.close().catch(() => {});
    };

    await remote.start();
    remoteReady = true;
    while (pendingFromClient.length > 0) {
      const msg = pendingFromClient.shift()!;
      await remote.send(msg);
    }
    await stdio.start();
    return;
  }

  // Fallback: Gloss desktop/dev isn't running yet, serve SQLite directly over stdio.
  const db = new ReaderDatabase();
  const server = createReaderMcpServer(db);
  await server.connect(stdio);

  const shutdown = async () => {
    await server.close().catch(() => {});
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

function isExecutedDirectly(): boolean {
  if (process.argv.includes('--gloss-mcp-bridge')) return true;
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(fileURLToPath(import.meta.url)) ===
      fs.realpathSync(path.resolve(process.argv[1]))
    );
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  void runBridge().catch((err) => {
    console.error('[gloss-mcp] fatal:', err);
    process.exit(1);
  });
}
