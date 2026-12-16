import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

for (const [signal, host] of [['SIGTERM', undefined], ['SIGINT', '0.0.0.0']]) {
  test(`startup uses ${host ? 'the configured host' : 'loopback by default'} and ${signal} drains requests`, async () => {
    const env = { ...process.env, PORT: '0', PARCEL_API_KEY: 'test-key' };
    if (host) env.HOST = host;
    else delete env.HOST;
    const child = spawn(process.execPath, [fileURLToPath(new URL('../index.js', import.meta.url))], {
      env, stdio: ['ignore', 'pipe', 'pipe']
    });
    const exited = once(child, 'exit');
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await once(lines, 'line');
      const match = /^Parcel MCP server listening on ([\d.]+):(\d+)$/.exec(line);
      assert.ok(match, line);
      assert.equal(match[1], host || '127.0.0.1');
      const body = JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
      });
      const req = request({
        host: '127.0.0.1', port: Number(match[2]), path: '/mcp', method: 'POST',
        headers: {
          expect: '100-continue', 'content-type': 'application/json',
          accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body)
        }
      });
      req.flushHeaders();
      await once(req, 'continue');
      child.kill(signal);
      req.end(body);
      const [response] = await once(req, 'response');
      response.resume();
      await once(response, 'end');
      assert.equal(response.statusCode, 200);
      assert.deepEqual(await exited, [0, null]);
    } finally {
      lines.close();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });
}
