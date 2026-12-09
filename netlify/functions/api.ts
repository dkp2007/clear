import serverless from 'serverless-http';
import { createApp } from '../../src/server/app.js';

// Netlify serves the Vite client separately; this function owns the Express API.
const app = createApp({ staticDir: '__netlify_static_handled_by_host__' });

export const handler = serverless(app);
