# Gmail Voice Reply (v1.2)

Manifest V3 Chrome/Edge extension + Cloudflare Worker proxy that adds a voice-to-draft reply toolbar to Gmail using the Web Speech API and the Anthropic Messages API.

## Project Structure

- `extension/` — Load this folder unpacked in Chrome/Edge (`manifest.json`, `icons/`, `src/`).
  - `src/background.js` — Service worker handling Anthropic SSE streaming, `retry-after`/backoff retries, 45s idle timeout, cancellation, and authenticated proxy routing.
  - `src/prompts.js` — System prompt (with `<thread>` untrusted-data guard and language matching) and user message builder.
  - `src/selectors.js` — Centralized Gmail DOM selectors for fast hot-fixing.
  - `src/thread.js` — Thread scraper, quote/signature/disclaimer cleaner, expand-all helper, and token-budget trimmer.
  - `src/compose.js` — Reply/forward detection (clicks, shortcuts, DOM heuristics), Trusted-Types-safe draft insertion, and Undo snapshots.
  - `src/speech.js` — Web Speech API wrapper with ~60s continuous restart loop, `resultIndex` deduplication, 10s silence cap, and 3-minute max duration.
  - `src/toolbar.js` — Shadow DOM toolbar UI using `adoptedStyleSheets` and zero `innerHTML`.
  - `src/content.js` — Debounced `MutationObserver` and SPA navigation (`hashchange`/`popstate`) lifecycle controller.
  - `src/options.html` / `options.css` / `options.js` — Settings page (Proxy URL, Proxy Auth Token, Test Connection, optional direct API key).
- `worker/` — Zero-dependency Cloudflare Worker proxy (`wrangler.toml`, `src/index.js`, `src/auth.js`, `test/worker.test.js`).

---

## 1. Deploy the Cloudflare Worker Proxy

The Worker keeps `ANTHROPIC_API_KEY` on Cloudflare's edge and protects `POST /draft` and `GET /me` with a Bearer token (`PROXY_AUTH_TOKEN`), optional Chrome Extension ID allowlisting, payload sanitization, and a `max_tokens` cap.

1. **Generate a strong auth token** (save this — you'll paste it into Cloudflare Secrets and the extension's Options page):
   ```bash
   cd worker
   npm run gen-token
   ```
2. **Authenticate Wrangler with Cloudflare** (one-time):
   ```bash
   npx wrangler login
   ```
3. **Configure your custom subdomain** in `worker/wrangler.toml` — currently set to `voicereply.3fconstruction.net` (if self-hosting on another domain, change `pattern` or remove `routes` to deploy on `*.workers.dev`):
   ```toml
   routes = [
     { pattern = "voicereply.3fconstruction.net", custom_domain = true }
   ]
   ```
4. **Set Worker secrets** (encrypted in Cloudflare, never committed):
   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler secret put PROXY_AUTH_TOKEN
   ```
5. **Deploy**:
   ```bash
   npm run deploy
   ```
6. **Verify**:
   ```bash
   curl https://voicereply.3fconstruction.net/health
   ```

### Optional Hardening
After loading the extension in Chrome, copy its Extension ID from `chrome://extensions` and add it to `ALLOWED_EXTENSION_IDS` in `worker/wrangler.toml`, then run `npm run deploy` again to lock CORS + Origin checks strictly to your extension.

---

## 2. Install & Configure the Chrome/Edge Extension

1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode** (top right).
2. Click **Load unpacked** and select the **`extension/`** folder inside this repository.
3. Click the **Gmail Voice Reply** toolbar icon (or **Details → Extension options**).
4. Enter:
   - **Backend Proxy URL**: `https://voicereply.3fconstruction.net` (or your own deployed Worker URL)
   - **Proxy Auth Token**: the token generated in step 1
   - Leave **Direct Anthropic API Key** blank.
5. Click **Test** to verify authentication (`Connected to proxy (owner)`), then click **Save Settings**.
6. Refresh Gmail (`https://mail.google.com`).

---

## 3. Usage

1. Open any email thread in Gmail and click **Reply**, **Reply All**, or **Forward** (or press `r`, `a`, or `f`).
2. Click **Voice Reply** in the injected toolbar above the compose box and allow microphone access for `mail.google.com`.
3. Click **Stop** (or pause 10 seconds to auto-stop). Edit the transcript if needed.
4. Click **Generate** to stream Claude's draft directly into the compose body above quoted text and your signature.
5. Use **Regenerate** to try another draft, **Undo** to restore the original compose body, or edit and click Gmail's **Send** button manually.

---

## Local Development & Testing

```bash
cd worker
npm test                  # Run unit tests (auth, origin lock, guardrails, streaming)
cp .dev.vars.example .dev.vars   # Fill in local test values (gitignored)
npm run dev               # Run Worker locally on http://localhost:8787
```

## Expanding to Multiple Users Later

Authentication is isolated in `worker/src/auth.js` (`resolveTokenUser`). To expand beyond single-user mode:
- Bind a Cloudflare **D1** database or **KV** namespace to the Worker.
- Store SHA-256 hashes of per-user tokens alongside `{ id, email, role, active, monthlyLimit }`.
- Swap `resolveTokenUser` to look up the hashed token in KV/D1 and add admin routes (e.g., behind Cloudflare Access or `user.role === 'admin'`) for an admin portal.

## License

MIT — see [LICENSE](LICENSE).
