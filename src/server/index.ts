import 'dotenv/config';
import { createApp } from './app.js';

const port = Number.parseInt(process.env.PORT ?? '8080', 10) || 8080;
const app = createApp();

app.listen(port, () => {
  const hasKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const status = hasKey ? 'Gemini connected' : 'GEMINI_API_KEY missing';
  console.log(`Clear server listening on http://localhost:${port} [${status}]`);
});
