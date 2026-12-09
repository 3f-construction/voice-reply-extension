/**
 * Shadow DOM toolbar UI built strictly with createElement + adoptedStyleSheets (Trusted Types & CSP safe).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const TRANSCRIPT_WORD_CAP = 2000;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const TOOLBAR_CSS = `
    :host {
      display: block;
      position: relative;
      z-index: 2;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      font-size: 13px;
      color: #1f2937;
      margin: 4px 0 10px 0;
    }
    .vr-shell {
      background: #f8fafc;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .vr-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .vr-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #1e293b;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      line-height: 1.4;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .vr-btn:hover:not(:disabled) {
      background: #f1f5f9;
      border-color: #94a3b8;
    }
    .vr-btn:disabled {
      opacity: 0.48;
      cursor: not-allowed;
    }
    .vr-btn-mic.listening {
      background: #dc2626;
      border-color: #b91c1c;
      color: #ffffff;
    }
    .vr-btn-primary {
      background: #1d4ed8;
      border-color: #1e40af;
      color: #ffffff;
    }
    .vr-btn-primary:hover:not(:disabled) {
      background: #1e40af;
      border-color: #1e3a8a;
    }
    .vr-status {
      margin-left: auto;
      font-size: 11px;
      font-weight: 600;
      color: #475569;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .vr-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #94a3b8;
      display: inline-block;
    }
    .vr-dot.listening { background: #dc2626; }
    .vr-dot.drafting { background: #2563eb; }
    .vr-dot.done { background: #16a34a; }
    .vr-dot.error { background: #d97706; }
    .vr-badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fde68a;
      display: none;
    }
    .vr-badge.visible { display: inline-block; }
    .vr-transcript-wrap {
      display: none;
      flex-direction: column;
      gap: 4px;
    }
    .vr-transcript-wrap.visible {
      display: flex;
    }
    .vr-textarea {
      width: 100%;
      box-sizing: border-box;
      min-height: 46px;
      max-height: 140px;
      resize: vertical;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 6px 8px;
      font-family: inherit;
      font-size: 12.5px;
      color: #0f172a;
      background: #ffffff;
    }
    .vr-textarea:read-only {
      background: #f1f5f9;
      color: #334155;
    }
    .vr-interim {
      font-size: 12px;
      color: #64748b;
      font-style: italic;
      min-height: 0;
    }
    .vr-error {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #991b1b;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
    }
    .vr-error.visible {
      display: flex;
    }
    .vr-error-actions {
      display: inline-flex;
      gap: 6px;
      flex-shrink: 0;
    }
    .vr-link-btn {
      background: #ffffff;
      border: 1px solid #fca5a5;
      color: #991b1b;
      border-radius: 5px;
      padding: 2px 8px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .vr-link-btn:hover {
      background: #fee2e2;
    }
  `;

  let sharedSheet = null;
  function getStyleSheet() {
    if (!sharedSheet) {
      sharedSheet = new CSSStyleSheet();
      sharedSheet.replaceSync(TOOLBAR_CSS);
    }
    return sharedSheet;
  }

  function createMicSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '9');
    rect.setAttribute('y', '2');
    rect.setAttribute('width', '6');
    rect.setAttribute('height', '11');
    rect.setAttribute('rx', '3');

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M5 10a7 7 0 0 0 14 0');

    const line1 = document.createElementNS(SVG_NS, 'line');
    line1.setAttribute('x1', '12');
    line1.setAttribute('y1', '17');
    line1.setAttribute('x2', '12');
    line1.setAttribute('y2', '22');

    const line2 = document.createElementNS(SVG_NS, 'line');
    line2.setAttribute('x1', '8');
    line2.setAttribute('y1', '22');
    line2.setAttribute('x2', '16');
    line2.setAttribute('y2', '22');

    svg.append(rect, path, line1, line2);
    return svg;
  }

  function countWords(text) {
    const trimmed = (text || '').trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }

  GVR.VoiceToolbar = class VoiceToolbar {
    constructor(callbacks) {
      this.callbacks = callbacks;
      this.isListening = false;
      this.isDrafting = false;
      this.hasGeneratedOnce = false;
      this.canUndo = false;

      this.host = document.createElement('div');
      this.host.setAttribute('data-vr-toolbar-host', 'true');
      this.shadow = this.host.attachShadow({ mode: 'open' });
      this.shadow.adoptedStyleSheets = [getStyleSheet()];

      this.buildDom();
      this.updateButtonStates();
    }

    buildDom() {
      const shell = document.createElement('div');
      shell.className = 'vr-shell';

      const row = document.createElement('div');
      row.className = 'vr-row';

      this.micBtn = document.createElement('button');
      this.micBtn.type = 'button';
      this.micBtn.className = 'vr-btn vr-btn-mic';
      this.micLabel = document.createElement('span');
      this.micLabel.textContent = 'Voice Reply';
      this.micBtn.append(createMicSvg(), this.micLabel);
      this.micBtn.addEventListener('click', () => this.callbacks.onToggleMic());

      this.generateBtn = document.createElement('button');
      this.generateBtn.type = 'button';
      this.generateBtn.className = 'vr-btn vr-btn-primary';
      this.generateBtn.textContent = 'Generate';
      this.generateBtn.addEventListener('click', () => this.callbacks.onGenerate(false));

      this.regenBtn = document.createElement('button');
      this.regenBtn.type = 'button';
      this.regenBtn.className = 'vr-btn';
      this.regenBtn.textContent = 'Regenerate';
      this.regenBtn.addEventListener('click', () => this.callbacks.onGenerate(true));

      this.undoBtn = document.createElement('button');
      this.undoBtn.type = 'button';
      this.undoBtn.className = 'vr-btn';
      this.undoBtn.textContent = 'Undo';
      this.undoBtn.addEventListener('click', () => this.callbacks.onUndo());

      this.clearBtn = document.createElement('button');
      this.clearBtn.type = 'button';
      this.clearBtn.className = 'vr-btn';
      this.clearBtn.textContent = 'Clear';
      this.clearBtn.addEventListener('click', () => this.callbacks.onClear());

      this.noContextBadge = document.createElement('span');
      this.noContextBadge.className = 'vr-badge';
      this.noContextBadge.textContent = 'No thread context';

      this.wordCapBadge = document.createElement('span');
      this.wordCapBadge.className = 'vr-badge';
      this.wordCapBadge.textContent = 'Over 2,000 words';

      const statusWrap = document.createElement('span');
      statusWrap.className = 'vr-status';
      this.statusDot = document.createElement('span');
      this.statusDot.className = 'vr-dot';
      this.statusText = document.createElement('span');
      this.statusText.textContent = 'Ready';
      statusWrap.append(this.statusDot, this.statusText);

      row.append(
        this.micBtn,
        this.generateBtn,
        this.regenBtn,
        this.undoBtn,
        this.clearBtn,
        this.noContextBadge,
        this.wordCapBadge,
        statusWrap
      );

      this.transcriptWrap = document.createElement('div');
      this.transcriptWrap.className = 'vr-transcript-wrap';

      this.textarea = document.createElement('textarea');
      this.textarea.className = 'vr-textarea';
      this.textarea.placeholder = 'Spoken intent will appear here. You can edit it after stopping.';
      this.textarea.addEventListener('input', () => {
        this.updateWordCapBadge();
        this.updateButtonStates();
      });

      this.interimEl = document.createElement('div');
      this.interimEl.className = 'vr-interim';

      this.transcriptWrap.append(this.textarea, this.interimEl);

      this.errorBox = document.createElement('div');
      this.errorBox.className = 'vr-error';
      this.errorText = document.createElement('span');
      this.errorActions = document.createElement('div');
      this.errorActions.className = 'vr-error-actions';
      this.errorBox.append(this.errorText, this.errorActions);

      shell.append(row, this.transcriptWrap, this.errorBox);

      // Prevent Gmail's compose focus handlers and global keyboard shortcuts from
      // intercepting clicks/keystrokes inside our Shadow DOM toolbar & textarea.
      for (const evtName of ['keydown', 'keyup', 'keypress', 'mousedown', 'pointerdown', 'click', 'focusin']) {
        shell.addEventListener(evtName, (event) => {
          event.stopPropagation();
        });
      }

      this.shadow.append(shell);
    }

    getElement() {
      return this.host;
    }

    getTranscript() {
      return (this.textarea.value || '').trim();
    }

    setTranscript(finalText, interimText = '') {
      this.textarea.value = finalText || '';
      this.interimEl.textContent = interimText ? `… ${interimText}` : '';
      const hasContent = Boolean(finalText || interimText || this.isListening);
      this.transcriptWrap.classList.toggle('visible', hasContent);
      this.updateWordCapBadge();
      this.updateButtonStates();
    }

    clearTranscript() {
      this.textarea.value = '';
      this.interimEl.textContent = '';
      this.transcriptWrap.classList.remove('visible');
      this.hasGeneratedOnce = false;
      this.setNoThreadContext(false);
      this.clearError();
      this.setStatus('idle', 'Ready');
      this.updateWordCapBadge();
      this.updateButtonStates();
    }

    setListening(listening) {
      this.isListening = listening;
      this.textarea.readOnly = listening;
      this.micBtn.classList.toggle('listening', listening);
      this.micLabel.textContent = listening ? 'Stop' : 'Voice Reply';
      if (listening) {
        this.transcriptWrap.classList.add('visible');
        this.clearError();
      }
      this.updateButtonStates();
    }

    setDrafting(drafting) {
      this.isDrafting = drafting;
      if (drafting) {
        this.hasGeneratedOnce = true;
        this.clearError();
      }
      this.updateButtonStates();
    }

    setCanUndo(canUndo) {
      this.canUndo = canUndo;
      this.updateButtonStates();
    }

    setNoThreadContext(visible) {
      this.noContextBadge.classList.toggle('visible', Boolean(visible));
    }

    setStatus(kind, label) {
      this.statusDot.className = `vr-dot ${kind || ''}`.trim();
      this.statusText.textContent = label;
    }

    showError(message, { showRetry = false, retryHandler = null, showOptions = false } = {}) {
      this.errorText.textContent = message;
      this.errorActions.replaceChildren();

      if (showOptions) {
        const optBtn = document.createElement('button');
        optBtn.type = 'button';
        optBtn.className = 'vr-link-btn';
        optBtn.textContent = 'Open Options';
        optBtn.addEventListener('click', () => this.callbacks.onOpenOptions());
        this.errorActions.append(optBtn);
      }

      if (showRetry && retryHandler) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'vr-link-btn';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => retryHandler());
        this.errorActions.append(retryBtn);
      }

      this.errorBox.classList.add('visible');
    }

    clearError() {
      this.errorBox.classList.remove('visible');
      this.errorText.textContent = '';
      this.errorActions.replaceChildren();
    }

    disableMicUnsupported() {
      this.micBtn.disabled = true;
    }

    updateWordCapBadge() {
      const words = countWords(this.textarea.value);
      this.wordCapBadge.classList.toggle('visible', words > TRANSCRIPT_WORD_CAP);
    }

    updateButtonStates() {
      const hasTranscript = Boolean(this.getTranscript());
      this.generateBtn.disabled = !hasTranscript || this.isDrafting || this.isListening;
      this.regenBtn.disabled = !hasTranscript || !this.hasGeneratedOnce || this.isDrafting || this.isListening;
      this.undoBtn.disabled = !this.canUndo || this.isDrafting;
      this.clearBtn.disabled = (!hasTranscript && !this.isListening) || this.isDrafting;
    }

    destroy() {
      this.host.remove();
    }
  };
})();
