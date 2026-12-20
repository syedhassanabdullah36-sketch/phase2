import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to allocate ephemeral port.'));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 8000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await fetch(`${baseUrl}/api/health`);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`Server did not become ready within ${timeoutMs}ms: ${String(lastError)}`);
}

test('production start: dist/server.js boots cleanly under plain Node runtime', async () => {
  const serverBundlePath = path.resolve(process.cwd(), 'dist', 'server.js');
  const indexHtmlPath = path.resolve(process.cwd(), 'dist', 'index.html');
  assert.ok(fs.existsSync(serverBundlePath), 'Expected dist/server.js — run "npm run build" first.');
  assert.ok(fs.existsSync(indexHtmlPath), 'Expected dist/index.html — run "npm run build" first.');

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let stderr = '';

  const child = spawn(process.execPath, [serverBundlePath], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  try {
    const healthRes = await waitForHealth(baseUrl);
    assert.equal(healthRes.status, 200, `Unexpected health status; stderr=${stderr}`);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      data: {
        runtime: { environment: string };
        precision: { quantityScale: number };
        databases: { connectionStatus: string }[];
      };
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.data.runtime.environment, 'production');
    assert.equal(healthJson.data.precision.quantityScale, 1000);
    assert.ok(
      healthJson.data.databases.every((db) => db.connectionStatus === 'not_connected_unverified'),
    );

    const foundationRes = await fetch(`${baseUrl}/api/v1/foundation`);
    assert.equal(foundationRes.status, 200);
    const foundationJson = (await foundationRes.json()) as {
      ok: boolean;
      data: { dependencies: { name: string; installedVersion: string | null }[] };
    };
    assert.equal(foundationJson.ok, true);
    assert.ok(foundationJson.data.dependencies.length > 0);

    const spaRes = await fetch(`${baseUrl}/`);
    assert.equal(spaRes.status, 200);
    const html = await spaRes.text();
    assert.match(html, /DISTROVA Phase 2 Foundation/);

    const boundaryRes = await fetch(`${baseUrl}/api/v1/core-distribution/orders`);
    assert.equal(boundaryRes.status, 501);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
});
