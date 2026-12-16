import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

function homePage() {
  const appUrl = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
  const mcpUrl = (process.env.APP_MCP_URL || `${appUrl.replace(/\/$/, '')}/mcp`)
    .replaceAll('${APP_URL}', appUrl.replace(/\/$/, ''));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Parcel MCP Server</title></head><body>
<main><h1>Parcel MCP Server</h1>
<p>Connect an MCP client to view your recent or active Parcel deliveries and add deliveries.</p>
<h2>Setup</h2><ol>
<li>Generate a Parcel API key at <a href="https://web.parcelapp.net/">web.parcelapp.net</a> (Parcel Premium required).</li>
<li>Add a Streamable HTTP MCP server to your client with URL <code>${escapeHtml(mcpUrl)}</code>.</li>
<li>Set the <code>X-Parcel-API-Key</code> header in your client, or configure <code>PARCEL_API_KEY</code> on the server. If headers are unavailable, append <code>?apiKey=YOUR_KEY</code> to the URL.</li>
</ol><p>Header and query keys override the server key. Use HTTPS and a private, access-controlled deployment; a configured server key can be used by anyone who can reach the endpoint. Query keys can appear in client and proxy logs.</p>
<p>The server does not log or persist requests or responses. Parcel and any proxies or clients have their own data policies.</p>
<p><a href="https://parcelapp.net/help/api-view-deliveries.html">View deliveries API</a> · <a href="https://parcelapp.net/help/api-add-delivery.html">Add delivery API</a></p>
</main></body></html>`;
}

function makeMcpServer(apiKey, fetchImpl) {
  const server = new McpServer({ name: 'parcelapp-mcp', version: '1.0.0' });

  async function parcelRequest(path, options = {}) {
    try {
      const response = await fetchImpl(`https://api.parcel.app/external/${path}`, {
        ...options,
        headers: { 'api-key': apiKey, ...(options.body ? { 'content-type': 'application/json' } : {}) },
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(30000)])
      });
      const data = await response.json();
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        isError: !response.ok || data?.success === false
      };
    } catch {
      return { content: [{ type: 'text', text: 'Unable to retrieve a valid response from Parcel.' }], isError: true };
    }
  }

  server.registerTool('view_deliveries', {
    description: 'View cached recent or active Parcel deliveries. This does not refresh tracking information.',
    inputSchema: { filter_mode: z.enum(['active', 'recent']).optional().describe('Delivery filter; defaults to recent.') },
    annotations: { readOnlyHint: true, openWorldHint: true }
  }, async ({ filter_mode }, { signal }) => {
    const query = filter_mode ? `?filter_mode=${filter_mode}` : '';
    return parcelRequest(`deliveries/${query}`, { signal });
  });

  server.registerTool('add_delivery', {
    description: 'Add one delivery to Parcel. Tracking information may not be available immediately.',
    inputSchema: {
      tracking_number: z.string().min(1).describe('Tracking number.'),
      carrier_code: z.string().min(1).describe('Parcel carrier code.'),
      description: z.string().min(1).describe('Delivery description.'),
      language: z.string().optional().describe('Two-letter ISO 639-1 language code.'),
      send_push_confirmation: z.boolean().optional().describe('Send a push notification when added.'),
      postcode: z.string().optional().describe('Postcode for carriers that require it.'),
      email: z.string().optional().describe('Email associated with the order.')
    },
    annotations: { destructiveHint: false, openWorldHint: true }
  }, async (args, { signal }) => parcelRequest('add-delivery/', { method: 'POST', body: JSON.stringify(args), signal }));
  return server;
}

export function createApp({ apiKey = process.env.PARCEL_API_KEY, fetchImpl = fetch } = {}) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(homePage());
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    const key = req.headers['x-parcel-api-key']?.trim() || url.searchParams.get('apiKey')?.trim() || apiKey?.trim();
    if (!key) {
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'ApiKey realm="parcelapp-mcp"'
      }).end(JSON.stringify({
        error: 'Parcel API key required. Set the X-Parcel-API-Key header, supply the apiKey query parameter, or configure PARCEL_API_KEY on the server.'
      }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const server = makeMcpServer(key, fetchImpl);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null
        }));
      } else {
        res.end();
      }
    }
  });
}
