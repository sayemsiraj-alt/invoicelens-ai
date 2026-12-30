import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { attachAuthContext } from './server/auth';
import { getDb } from './server/db';
import { recoverIncompleteJobs } from './server/queue';
import { apiRouter } from './server/routes';
import { ensureExtendedFeatureDemoRecords, seedInitialWorkspaceIfEmpty } from './server/seed';

const PORT = Number(process.env.PORT ?? 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer(): Promise<void> {
  // Initialize SQLite schema & WAL mode
  getDb();

  // Seed realistic real-file fixtures only when database is empty
  try {
    await seedInitialWorkspaceIfEmpty();
    await ensureExtendedFeatureDemoRecords();
  } catch (err) {
    console.error('Seed initialization warning:', err);
  }

  // Resume any jobs interrupted while queued or running before restart
  try {
    const recovery = recoverIncompleteJobs();
    if (recovery.recovered > 0 || recovery.exhausted > 0) {
      console.log(
        `Queue recovery: ${recovery.recovered} re-queued, ${recovery.exhausted} exhausted.`
      );
    }
  } catch (err) {
    console.error('Queue recovery warning:', err);
  }

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));
  app.use(express.text({ type: ['message/rfc822', 'text/plain'], limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(attachAuthContext);

  app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
  });

  app.use('/api', apiRouter);

  // Unknown API routes return clean JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`InvoiceLens AI server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
