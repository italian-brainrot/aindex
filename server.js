import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAindexServer } from './src/server.js';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const dataDir = process.env.AINDEX_DATA_DIR ?? path.join(projectRoot, 'data');

const server = await createAindexServer({ dataDir });
server.listen(port, host, () => {
  console.log(`aindex is running at http://localhost:${port}`);
  console.log(`Data directory: ${dataDir}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
