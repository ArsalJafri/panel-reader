import { createApp } from './app.js';
import { loadConfig } from './config.js';

const shutdownMs = 8000;

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const server = createApp(config);
server.listen(config.port, () => {
  console.log(`Panel Reader is on http://localhost:${server.address().port}`);
});

function stop() {
  server.close();
  setTimeout(() => server.closeAllConnections(), shutdownMs).unref();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
