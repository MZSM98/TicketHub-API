import express from 'express';
import { pingDatabase } from '@tickethub/common/db';
import { healthHandler } from '@tickethub/common/health';
import { errorHandler, notFound } from '@tickethub/common/http';
import { config } from './config.js';
import { router as internalRouter } from './routes/internal.js';
import { router as ticketsRouter } from './routes/tickets.js';
import { pingStorage } from './storage.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.get('/health', healthHandler('ticket', [pingDatabase, pingStorage]));

const api = express.Router();
api.use(ticketsRouter, internalRouter);
app.use('/api/v1', api);

app.use(() => {
  throw notFound();
});
app.use(errorHandler);

const server = app.listen(config.port, () => {
  console.log(`ticket-service escuchando en el puerto ${config.port}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
