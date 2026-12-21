# DROE

DROE AI Project — Main development repository.

## Running & Hosting (Node.js + Express)

DROE runs an Express 5 server (`server.ts`) natively on **Node.js 22** (`>=22.18.0 <23`), serving both the REST/SSE AI Engine API (`/api/engine/*`, `/api/dev/*`) and—when `NODE_ENV=production`—the compiled Vite frontend (`dist/`).

- **Install dependencies (using `bun.lock`):** `NODE_ENV=development bun install --frozen-lockfile`
- **Build:** `bun run build`
- **Start production server:** `node server.ts`
- **Health check endpoint:** `GET /api/engine/health`
- **Render Blueprint:** Configured in `render.yaml` (`runtime: node`, `plan: free`, `branch: main`).

The server binds to `0.0.0.0` and automatically reads `process.env.PORT` (falling back to `3000` if unset or invalid).

## Environment Variables & Secrets

- **Never commit real API keys or `.env` files to GitHub.** `.env` and `.env.*` are excluded in `.gitignore` (only `.env.example` is tracked).
- Add secret values strictly in your hosting platform's Environment / Secrets settings (e.g., Render Dashboard → Environment).
- Secrets are read exclusively on the server side (`server.ts` / `engine/`) and are never embedded in the web bundle or Android APK.

### Server & Hosting Core

| Variable | Status | Secret | Default | When to Set & Purpose |
| --- | --- | --- | --- | --- |
| `PORT` | Automatic (host) | No | `3000` | Automatically provided by hosting platforms (Render, etc.) via `process.env.PORT`. Set manually only if overriding locally. |
| `NODE_ENV` | Required (prod) | No | `development` | Set to `production` on hosting platforms so Express serves `dist/` instead of Vite dev middleware. |
| `NODE_VERSION` | Required (Render) | No | `"22"` | Tells Render/hosting platforms to run Node.js 22 (required for native `node server.ts` execution). |
| `APP_URL` | Optional | No | — | Server's public HTTPS URL; its origin is automatically added to the API CORS allowlist. |
| `DROE_CORS_ALLOWED_ORIGINS` | Optional | No | — | Comma-separated extra trusted HTTPS origins allowed by API CORS. Capacitor origins (`https://localhost`, `http://localhost`, `capacitor://localhost`, `ionic://localhost`) are already allowed by default. |

### AI Engine & Temporary Gemini Configuration

| Variable | Status | Secret | Default | When to Set & Purpose |
| --- | --- | --- | --- | --- |
| `DROE_ACTIVE_PROVIDER` | Optional | No | `unconfigured` | Leave `unconfigured` to auto-select `open-weight` → `droe-custom` → `gemini`, or force a provider (`gemini`, `open-weight`, `droe-custom`). |
| `DROE_ACTIVE_MODEL` | Optional | No | — | Optional global model ID override. Leave empty to use the active provider's default model. |
| `GEMINI_API_KEY` | Conditional* | **Yes** | — | Primary Gemini API key (used automatically in environments where it is managed/reserved, such as Google AI Studio Build). |
| `DROE_GEMINI_API_KEY` | **Required*** | **Yes** | — | Server-only Gemini API key used when hosting on Render/Node.js or whenever `GEMINI_API_KEY` is unavailable/reserved. **One of `GEMINI_API_KEY` or `DROE_GEMINI_API_KEY` is required for Gemini mode.** |
| `DROE_GEMINI_MODEL` | Recommended | No | `gemini-3.5-flash-lite` | Default model ID for the temporary Gemini API provider. |

### Optional Providers & Security (Leave Empty Unless Needed)

| Variable | Status | Secret | Default | When to Set & Purpose |
| --- | --- | --- | --- | --- |
| `DROE_OPEN_WEIGHT_ENDPOINT` | Optional | No | — | Base URL for an OpenAI-compatible open-weight API (e.g., Groq). Commented out in `.env.example` so it never overrides Gemini accidentally. |
| `DROE_OPEN_WEIGHT_MODEL` | Optional | No | — | Default model ID for the open-weight provider. |
| `DROE_OPEN_WEIGHT_MODELS` | Optional | No | — | Comma-separated list of selectable open-weight model IDs. |
| `DROE_OPEN_WEIGHT_API_KEY` | Optional | **Yes** | — | API key for the open-weight endpoint (only needed when switching away from Gemini). |
| `DROE_ALLOW_PRIVATE_ENDPOINTS` | Optional | No | `false` | Security guard blocking RFC-1918/private URLs. Keep `false` in production; set `true` only for local LAN tests. |
| `DROE_CUSTOM_MODEL_ENDPOINT` | Optional | No | — | Future fine-tuned DROE custom model endpoint URL. |
| `DROE_CUSTOM_MODEL_ID` | Optional | No | — | Model ID for the custom DROE endpoint. |
| `DROE_CUSTOM_MODEL_API_KEY` | Optional | **Yes** | — | API key for the future custom DROE endpoint. |

### Optional Web Search, Media, Sync & Auth

| Variable | Status | Secret | Default | When to Set & Purpose |
| --- | --- | --- | --- | --- |
| `DROE_SEARCH_PROVIDER` | Optional | No | `multi-public` | Web search mode. Default public multi-source search requires no API key; set `searxng` to prefer a custom SearXNG instance first. |
| `DROE_SEARCH_ENDPOINT` | Optional | No | — | Public HTTPS endpoint for SearXNG (used only when `DROE_SEARCH_PROVIDER=searxng`). |
| `DROE_MEDIA_IMAGE_ENDPOINT` / `_MODEL` | Optional | No | — | Image generation provider endpoint and model ID (leave empty until configured). |
| `DROE_MEDIA_IMAGE_API_KEY` | Optional | **Yes** | — | Image generation API key (server-side only). |
| `DROE_MEDIA_AUDIO_ENDPOINT` / `_MODEL` | Optional | No | — | Audio generation provider endpoint and model ID (leave empty until configured). |
| `DROE_MEDIA_AUDIO_API_KEY` | Optional | **Yes** | — | Audio generation API key (server-side only). |
| `DROE_MEDIA_VIDEO_ENDPOINT` / `_MODEL` | Optional | No | — | Video generation provider endpoint and model ID (leave empty until configured). |
| `DROE_MEDIA_VIDEO_API_KEY` | Optional | **Yes** | — | Video generation API key (server-side only). |
| `DROE_SYNC_PROVIDER` | Optional | No | `local-only` | Expandable cloud sync boundary mode (local-only by default). |
| `DROE_SYNC_ENDPOINT` | Optional | No | — | Future cloud sync API endpoint URL. |
| `DROE_AUTH_ISSUER` | Optional | No | — | Future OIDC/auth issuer URL. |

### Frontend / Android Build-Time Only

| Variable | Status | Secret | Default | When to Set & Purpose |
| --- | --- | --- | --- | --- |
| `VITE_DROE_ENGINE_URL` | Required for APK | No | *(empty)* | Leave empty for same-origin web hosting. Set to your deployed server's HTTPS URL **only when building the Android Capacitor APK**. |

## Tests

```bash
npm test
```
