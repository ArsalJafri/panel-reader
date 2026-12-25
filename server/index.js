import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { projectRoot, readConfig } from './config.js';

const shutdownMs = 8000;

// Variables already set in the environment win over the file.
const envFile = join(projectRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

let config;
try {
  config = readConfig(process.env);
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
