import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { get, request } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../server.js';

const calls = [];
const app = createApp({
  apiKey: 'environment-key',
  fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ success: true, deliveries: [] }), {
      headers: { 'content-type': 'application/json' }
    });
  }
});
let base;

before(async () => {
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.address().port}`;
});
after(async () => new Promise((resolve) => app.close(resolve)));

async function rpc(method, params, { query = '', headers = {} } = {}) {
  return fetch(`${base}/mcp${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
}

test('homepage and stateless MCP discovery', async () => {
  const home = await fetch(base);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Streamable HTTP/);
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('mcp-session-id'), null);
  assert.equal((await init.json()).result.serverInfo.name, 'parcelapp-mcp');
  const list = await rpc('tools/list', {});
  assert.deepEqual((await list.json()).result.tools.map((tool) => tool.name), ['view_deliveries', 'add_delivery']);
});

test('homepage uses the configured port unless an explicit URL is provided', async () => {
  const original = { PORT: process.env.PORT, APP_URL: process.env.APP_URL, APP_MCP_URL: process.env.APP_MCP_URL };
  try {
    process.env.PORT = '8080';
    delete process.env.APP_URL;
    delete process.env.APP_MCP_URL;
    assert.match(await (await fetch(base)).text(), /http:\/\/localhost:8080\/mcp/);
    process.env.APP_URL = 'https://example.com/';
    assert.match(await (await fetch(base)).text(), /https:\/\/example.com\/mcp/);
    process.env.APP_MCP_URL = '${APP_URL}/custom';
    assert.match(await (await fetch(base)).text(), /https:\/\/example.com\/custom/);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('rejects malformed URLs and continues serving requests', async () => {
  const status = await new Promise((resolve, reject) => {
    get(`${base}//[`, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 400);
  assert.equal((await fetch(base)).status, 200);
});

test('forwards client keys with precedence and forwards both API operations', async () => {
  const view = await rpc('tools/call', { name: 'view_deliveries', arguments: { filter_mode: 'active' } }, {
    query: '?apiKey=query-key', headers: { 'x-parcel-api-key': 'header-key' }
  });
  assert.equal((await view.json()).result.isError, false);
  assert.equal(calls.at(-1).url, 'https://api.parcel.app/external/deliveries/?filter_mode=active');
  assert.equal(calls.at(-1).options.headers['api-key'], 'header-key');

  const args = { tracking_number: '12345', carrier_code: 'pholder', description: 'Package', language: 'en', postcode: '123', email: 'test@example.com', send_push_confirmation: true };
  const add = await rpc('tools/call', { name: 'add_delivery', arguments: args }, { query: '?apiKey=query-key' });
  assert.equal((await add.json()).result.isError, false);
  assert.equal(calls.at(-1).url, 'https://api.parcel.app/external/add-delivery/');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.equal(calls.at(-1).options.headers['api-key'], 'query-key');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), args);

  await rpc('tools/call', { name: 'view_deliveries', arguments: {} });
  assert.equal(calls.at(-1).options.headers['api-key'], 'environment-key');
  assert.equal(calls.at(-1).url, 'https://api.parcel.app/external/deliveries/');
});

for (const [name, args] of [
  ['view_deliveries', {}],
  ['add_delivery', { tracking_number: '123', carrier_code: 'carrier', description: 'Package' }]
]) {
  test(`cancels the ${name} Parcel request when the client disconnects`, async () => {
    let started;
    const fetchStarted = new Promise((resolve) => { started = resolve; });
    const cancelApp = createApp({
      apiKey: 'key',
      fetchImpl: (_url, { signal }) => {
        started(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
    });
    await new Promise((resolve) => cancelApp.listen(0, '127.0.0.1', resolve));
    const req = request(`http://127.0.0.1:${cancelApp.address().port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    });
    req.on('error', () => {});
    try {
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
      const signal = await fetchStarted;
      assert.equal(signal.aborted, false);
      const aborted = once(signal, 'abort', { signal: AbortSignal.timeout(2000) });
      req.destroy();
      await aborted;
      assert.equal(signal.aborted, true);
    } finally {
      req.destroy();
      cancelApp.closeAllConnections();
      await new Promise((resolve) => cancelApp.close(resolve));
    }
  });
}

test('preserves the Parcel request timeout', async () => {
  const timeout = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  let started;
  const fetchStarted = new Promise((resolve) => { started = resolve; });
  AbortSignal.timeout = (milliseconds) => {
    assert.equal(milliseconds, 30000);
    return timeout.signal;
  };
  const timeoutApp = createApp({
    apiKey: 'key',
    fetchImpl: (_url, { signal }) => {
      started(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
  });
  await new Promise((resolve) => timeoutApp.listen(0, '127.0.0.1', resolve));
  try {
    const response = fetch(`http://127.0.0.1:${timeoutApp.address().port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_deliveries', arguments: {} } })
    });
    const signal = await fetchStarted;
    timeout.abort();
    assert.equal(signal.aborted, true);
    assert.equal((await (await response).json()).result.isError, true);
  } finally {
    AbortSignal.timeout = originalTimeout;
    timeoutApp.closeAllConnections();
    await new Promise((resolve) => timeoutApp.close(resolve));
  }
});

test('rejects invalid input and browser origins without contacting Parcel', async () => {
  const count = calls.length;
  const invalid = await rpc('tools/call', { name: 'add_delivery', arguments: { tracking_number: '123' } });
  assert.equal((await invalid.json()).result.isError, true);
  const origin = await rpc('tools/list', {}, { headers: { origin: 'https://example.com' } });
  assert.equal(origin.status, 403);
  assert.equal(calls.length, count);
});

test('requires a key if no source is configured', async () => {
  const noKeyApp = createApp({ apiKey: '' });
  await new Promise((resolve) => noKeyApp.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${noKeyApp.address().port}/mcp`, { method: 'POST' });
    assert.equal(response.status, 401);
  } finally {
    await new Promise((resolve) => noKeyApp.close(resolve));
  }
});

test('reports Parcel and network failures as tool errors', async () => {
  for (const fetchImpl of [
    async () => new Response(JSON.stringify({ success: false, error_message: 'Rejected' }), { status: 400 }),
    async () => { throw new Error('sensitive details'); }
  ]) {
    const failingApp = createApp({ apiKey: 'key', fetchImpl });
    await new Promise((resolve) => failingApp.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${failingApp.address().port}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_deliveries', arguments: {} } })
      });
      const body = await response.text();
      assert.equal(JSON.parse(body).result.isError, true);
      assert.doesNotMatch(body, /sensitive details/);
    } finally {
      await new Promise((resolve) => failingApp.close(resolve));
    }
  }
});
