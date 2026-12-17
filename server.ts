import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { getDb } from './server/db/database.ts';
import { seedDatabase } from './server/db/seed.ts';
import { createApiRouter } from './server/routes/api.ts';

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT || 3000);

  // Initialize SQLite database and idempotent demo seed
  const db = getDb();
  seedDatabase(db);

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16mb' }));
  app.use(express.urlencoded({ extended: true, limit: '16mb' }));

  // Mount REST APIs
  app.use('/api', createApiRouter());

  // Error handler for multer & JSON payload errors
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(400).json({ error: err.message || 'Bad request' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`WedSnap AI server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
