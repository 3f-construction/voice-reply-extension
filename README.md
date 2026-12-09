# Gmail Voice Reply

[![CI](https://github.com/3f-construction/voice-reply-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/3f-construction/voice-reply-extension/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/3f-construction/voice-reply-extension)](https://github.com/3f-construction/voice-reply-extension/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Speak your intent directly inside Gmail and stream an on-tone **Claude** draft into your Reply, Reply All, or Forward compose box — without ever auto-sending.

Includes an optional, zero-dependency **Cloudflare Worker proxy** so teams and individuals can keep their Anthropic API key off the browser.

---

## Features

- **Voice-to-draft inside Gmail**: Injects a compact toolbar above Gmail's Reply, Reply All, and Forward boxes (Shadow DOM isolated, CSP & Trusted-Types safe).
- **Thread-aware drafting**: Reads the email thread (expanded messages, collapsed previews, and quoted history without shifting your scroll position, stripping signatures/disclaimers and trimming to a configurable token budget) so Claude matches your tone and register.
- **Live streaming & Undo**: Streams the draft directly above quoted text and your Gmail signature. One-click **Regenerate** or **Undo** restores your original draft cleanly.
- **Editable transcript**: Review or tweak what you spoke before clicking **Generate** (handles Chrome's ~60s speech restart, 10s silence auto-stop, and 3-minute max duration).
- **Proxy-first security**: Supports a protected Cloudflare Worker proxy (Bearer token auth, constant-time validation, model/token/size guardrails) or direct local Anthropic API key storage.

---

## Download & Install (Chrome / Brave / Edge / Arc)

> **Browser support:** When connected to the Cloudflare Worker proxy, voice capture uses standard `MediaRecorder` + **Cloudflare Workers AI Whisper**, which works in **Brave, Chrome, Edge, Arc, Vivaldi, and any Chromium browser**. Without a proxy (direct Anthropic key mode), the extension falls back to the browser Web Speech API (Chrome / Edge only).

1. **Download the latest release**:
   Go to [**Releases → Latest**](https://github.com/3f-construction/voice-reply-extension/releases/latest) and download **`gmail-voice-reply-v*.zip`**.
2. **Unzip the file** to a permanent folder on your computer (don't delete this folder after loading — Chrome reads the extension from it).
3. **Load it in Chrome or Edge**:
   - Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
   - Turn on **Developer mode** (top-right toggle).
   - Click **Load unpacked** and select the extracted **`gmail-voice-reply`** folder (the folder containing `manifest.json`).
4. **Configure your connection** (choose Option A or Option B below).
5. **Refresh Gmail** (`https://mail.google.com`) so the toolbar attaches to your open tab.

---

## Configure the Extension

Click the **Gmail Voice Reply** icon in your browser toolbar (or go to `chrome://extensions` → **Details** → **Extension options**).

### Option A: Use a Backend Proxy *(Recommended)*

Keeps your Anthropic API key on a Cloudflare Worker instead of in your browser.

1. Enter your **Backend Proxy URL** (for example, `https://voicereply.3fconstruction.net` or your own deployed Worker URL).
2. Enter your **Proxy Auth Token** (stored locally on your device only in `chrome.storage.local`).
3. Leave **Direct Anthropic API Key** blank.
4. Click **Test** — Chrome will ask permission to connect to your proxy domain and confirm `Connected to proxy`.
5. Click **Save Settings**.

### Option B: Use Your Own Anthropic API Key Directly

1. Leave **Backend Proxy URL** and **Proxy Auth Token** blank.
2. Paste your Anthropic API key (`sk-ant-...`) into **Direct Anthropic API Key** (stored locally on your device only in `chrome.storage.local` — never synced to your Google account).
3. Click **Save Settings**.

### Optional Settings

- **Claude Model**: Defaults to `claude-sonnet-5-5` (change to any Claude model ID supported by your account/proxy).
- **Your Name**: Auto-detected from Gmail if left blank.
- **Tone Preset**: `Auto (match thread)`, `Formal`, `Casual`, or `Brief`.
- **Speech Language**: Choose your spoken language (BCP-47, e.g., `en-US`, `es-MX`, `fr-FR`, etc.).
- **Thread Context Token Budget**: Defaults to `12,000` tokens (~48,000 characters). Older messages are trimmed first while preserving the newest message and your last reply.

---

## How to Use

1. Open any email thread in Gmail and click **Reply**, **Reply All**, or **Forward** (or press `r`, `a`, or `f`).
2. Click **Voice Reply** in the toolbar above the compose box.
   - The first time you use it, allow **Microphone** access for `mail.google.com` (on macOS, also ensure **System Settings → Privacy & Security → Microphone** allows Chrome/Edge).
3. Speak what you want to say in plain language (don't worry about filler words or phrasing).
4. Click **Stop** (or pause for 10 seconds to auto-stop). Edit the transcript text box if needed.
5. Click **Generate** to stream Claude's draft straight into your compose box.
6. Click **Regenerate** for another take, **Undo** to restore what was in the compose box before generating, or review/edit and click Gmail's **Send** button manually.

---

## Self-Hosting the Cloudflare Worker Proxy

The [`worker/`](worker/) folder contains a zero-dependency Cloudflare Worker that:
- Holds `ANTHROPIC_API_KEY` server-side and streams Claude drafts via `POST /draft`.
- Transcribes voice recordings via `POST /transcribe` using **Cloudflare Workers AI Whisper** (`@cf/openai/whisper-large-v3-turbo`) — no extra speech API key required.
- Protects `/draft`, `/transcribe`, and `/me` behind Bearer token authentication (`PROXY_AUTH_TOKEN`).

### Deploy in 5 Steps

1. **Generate a strong auth token** (save it for both Cloudflare and the extension's Options page):
   ```bash
   cd worker
   npm run gen-token
   ```
2. **Sign in to Cloudflare** (one-time):
   ```bash
   npx wrangler login
   ```
3. **Set your domain in [`worker/wrangler.toml`](worker/wrangler.toml)**:
   - Currently configured for `voicereply.3fconstruction.net` via Cloudflare Custom Domains (`custom_domain = true`, which automatically creates DNS + TLS when the domain is on Cloudflare DNS).
   - If self-hosting elsewhere, replace `pattern` with your own subdomain or remove the `routes` block to deploy to `*.workers.dev`.
4. **Upload encrypted secrets to Cloudflare**:
   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler secret put PROXY_AUTH_TOKEN
   ```
5. **Deploy & verify**:
   ```bash
   npm run deploy
   curl https://voicereply.3fconstruction.net/health
   ```

### Optional Proxy Hardening

In [`worker/wrangler.toml`](worker/wrangler.toml), you can also configure:
- `ALLOWED_EXTENSION_IDS`: Comma-separated Chrome extension IDs (copy yours from `chrome://extensions`) to lock CORS and `Origin` checks strictly to your extension.
- `ALLOWED_MODELS`: Comma-separated model allowlist (defaults to any `claude-*` model ID).
- `MAX_TOKENS_CAP`: Maximum output tokens per request (default `2048`).
- `MAX_BODY_BYTES`: Maximum incoming request body size in bytes (default `512000`).

### Expanding to Multiple Users Later

Authentication is isolated inside [`worker/src/auth.js`](worker/src/auth.js) (`resolveTokenUser`). To add multiple users and an admin portal later:
- Bind a Cloudflare **D1** database or **KV** namespace to the Worker.
- Store SHA-256 hashes of per-user tokens with `{ id, email, role, active, monthlyLimit }`.
- Swap `resolveTokenUser` to look up the hashed token in KV/D1 without modifying the drafting route.

---

## Privacy & Security

- **No auto-send**: The extension only drafts text into your compose box; you always review and click **Send** yourself.
- **Local secret storage**: Your Proxy Auth Token (or optional direct Anthropic API key) is stored strictly in `chrome.storage.local` and never synced via `chrome.storage.sync`.
- **Prompt-injection guard**: Thread contents are wrapped in `<thread>` tags and explicitly treated as untrusted data in the system prompt.
- **No tracking or telemetry**: Requests go only to your configured proxy (or directly to `api.anthropic.com`) and Chrome's Web Speech API.

---

## Project Structure

```text
.
├── extension/                  # Chrome/Edge MV3 extension (Load unpacked from here)
│   ├── manifest.json
│   ├── icons/
│   └── src/
│       ├── background.js       # Service worker: SSE streaming, retries, timeout, proxy auth
│       ├── prompts.js          # System prompt & user payload builder
│       ├── selectors.js        # Centralized Gmail DOM selectors
│       ├── thread.js           # Thread scraper, cleaner & token-budget trimmer
│       ├── compose.js          # Reply/forward detection, Trusted-Types insertion & Undo
│       ├── speech.js           # Web Speech API continuous wrapper
│       ├── toolbar.js          # Shadow DOM toolbar UI
│       ├── content.js          # MutationObserver & SPA lifecycle controller
│       └── options.*           # Settings UI & proxy connection test
├── worker/                     # Cloudflare Worker proxy
│   ├── wrangler.toml
│   ├── package.json
│   ├── src/
│   │   ├── index.js            # /health, /me, /draft routes & guardrails
│   │   └── auth.js             # Constant-time Bearer auth & origin checks
│   └── test/worker.test.js     # Automated Node unit tests
├── scripts/
│   └── package-extension.sh    # Builds dist/gmail-voice-reply-v<version>.zip + .sha256
└── .github/workflows/
    ├── ci.yml                  # Runs tests, syntax checks & uploads extension artifact
    └── release.yml             # Packages & publishes GitHub Releases on v* tags
```

---

## Development & Publishing Releases

```bash
# Run Worker unit tests
cd worker && npm test

# Run Worker locally on http://localhost:8787
cp worker/.dev.vars.example worker/.dev.vars
cd worker && npm run dev

# Build the downloadable extension zip locally
bash scripts/package-extension.sh
```

### Cutting a New GitHub Release

1. Bump `"version"` in [`extension/manifest.json`](extension/manifest.json) and commit to `main`.
2. Push a matching tag (for example `v1.2.1`):
   ```bash
   git tag v1.2.1
   git push origin v1.2.1
   ```
   GitHub Actions automatically runs tests, packages `gmail-voice-reply-v1.2.1.zip` (+ SHA-256 checksum), and publishes a GitHub Release. You can also trigger it manually from **Actions → Release Extension → Run workflow**.

---

## Troubleshooting

- **Toolbar doesn't appear in Gmail**: Make sure you refreshed Gmail after installing, and that you clicked **Reply**, **Reply All**, or **Forward** (the toolbar intentionally doesn't attach to brand-new Compose windows).
- **"Microphone access is blocked"**: Click the site settings icon next to `mail.google.com` in Chrome's address bar to allow the microphone. On macOS, also check **System Settings → Privacy & Security → Microphone**.
- **Voice button says "Unsupported" or "Speech service unreachable"**: If you're using Brave, Arc, or Vivaldi, make sure your **Backend Proxy URL** and **Proxy Auth Token** are configured in Options so voice uses Cloudflare Workers AI Whisper instead of Google's Chrome-only Web Speech API.

---

## License

MIT — see [LICENSE](LICENSE).
