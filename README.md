# ParcelApp MCP

A stateless Streamable HTTP MCP server for the [Parcel API](https://parcelapp.net/help/api.html). It exposes `view_deliveries` and `add_delivery`. Parcel requires a Premium subscription and limits API calls; viewing deliveries returns cached data and does not refresh tracking.

## Run locally

Requires Node.js 22.9 or later.

```sh
npm ci
cp .env.example .env
npm start
```

Open http://localhost:3000 for the setup guide. `PORT` controls the listening port and `HOST` defaults to `127.0.0.1`. Set `APP_URL` to the public base URL and optionally `APP_MCP_URL` to the public MCP endpoint shown on the homepage. Without `APP_URL`, the homepage uses `http://localhost:<PORT>`. `${APP_URL}` in `APP_MCP_URL` is expanded by the application.

## Docker

```sh
docker build -t parcelapp-mcp .
# Use unquoted values in .env (for example, PARCEL_API_KEY=abc1234).
docker run --rm --stop-timeout 40 -p 127.0.0.1:3000:3000 --env-file .env parcelapp-mcp
```

The container listens on `0.0.0.0` by default; publish its port only on trusted interfaces. If setting `PORT`, adjust both sides of the port mapping accordingly. Allow enough time for graceful shutdown in your deployment (Parcel requests time out after 30 seconds).

## Connect a client

Generate a key at https://web.parcelapp.net/. Add a **Streamable HTTP** MCP server at `http://localhost:3000/mcp`, or your public `APP_MCP_URL`. Provide the key in the `X-Parcel-API-Key` header, the `apiKey` query parameter, or as `PARCEL_API_KEY` on the server. Header takes precedence over query, which takes precedence over the environment. The key must be supplied on every MCP HTTP request. The server forwards it to Parcel in the `api-key` header.

Use HTTPS and restrict access to the server. **A server-wide key allows anyone who can reach the MCP endpoint to use that key**, including to add deliveries. Prefer the header to a query key: URLs can be recorded by clients, proxies, and other infrastructure. Browser-origin requests to `/mcp` are rejected to prevent websites from using a configured key; use a native or server-side MCP client.

The application does not log or persist requests, responses, keys, or delivery data. Clients, Parcel, and deployment infrastructure (such as reverse proxies) may have their own logging or retention policies; disable their request logging if needed.

See the Parcel documentation for [viewing deliveries](https://parcelapp.net/help/api-view-deliveries.html) and [adding a delivery](https://parcelapp.net/help/api-add-delivery.html), including carrier codes and current rate limits.

## Tests

```sh
npm test
```
