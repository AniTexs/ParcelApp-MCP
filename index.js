import { createApp } from './server.js';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const server = createApp().listen(port, host, () => {
  console.log(`Parcel MCP server listening on ${host}:${server.address().port}`);
});

let shuttingDown = false;
function forceShutdown() {
  server.closeAllConnections();
  process.exit(1);
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (shuttingDown) {
      forceShutdown();
      return;
    }
    shuttingDown = true;
    server.close();
    // Leave time before Docker's documented 40-second stop timeout.
    setTimeout(forceShutdown, 35000).unref();
  });
}
