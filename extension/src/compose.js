/**
 * Compose surface detection, reply-type inference, Trusted-Types-safe insertion, and Undo (Spec v1.2, Dev Notes B & G).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const DRAFT_ATTR = 'data-vr-draft';
  const GENERATED_NODE_ATTR = 'data-vr-generated';

  let lastIntentType = null;
  let lastIntentTimestamp = 0;

  GVR.recordReplyIntent = function recordReplyIntent(type) {
    if (!type) return;
    lastIntentType = type;
    lastIntentTimestamp = Date.now();
  };

  function getRecentIntent() {
    if (Date.now() - lastIntentTimestamp < 5000) {
      return lastIntentType;
    }
    return null;
  }

  GVR.isReplyOrForwardCompose = function isReplyOrForwardCompose(composeBody) {
    const dialog = composeBody.closest(GVR.SELECTORS.composeDialog);
    const inlineRoot = composeBody.closest(GVR.SELECTORS.inlineReplyRoot);

    // Inline reply inside an active thread view
    if (!dialog && inlineRoot && GVR.queryFirst(document, GVR.SELECTORS.subject)) {
      return true;
    }

    // Popped-out or reopened reply/forward draft: check for quoted history or reply-type selector
    const scope = dialog || inlineRoot || composeBody.parentElement;
    if (!scope) return false;

    if (composeBody.querySelector(GVR.SELECTORS.quoteOrSignature)) {
      if (composeBody.querySelector('.gmail_quote, .gmail_quote_container')) {
        return true;
      }
    }

    if (scope.querySelector(GVR.SELECTORS.replyTypeButton)) {
      return true;
    }

    // Gmail hidden form field "rm" holds the reference message ID on replies/forwards
    const form = composeBody.closest(GVR.SELECTORS.composeForm);
    const rmInput = form?.querySelector('input[name="rm"]');
    if (rmInput && rmInput.value) {
      return true;
    }

    // Recent explicit Reply / Reply All / Forward click or shortcut (r / a / f)
    if (getRecentIntent() && GVR.queryFirst(document, GVR.SELECTORS.subject)) {
      return true;
    }

    return false;
  };

  GVR.detectReplyType = function detectReplyType(composeBody) {
    const recent = getRecentIntent();
    if (recent) return recent;

    const scope =
      composeBody.closest(GVR.SELECTORS.composeDialog) ||
      composeBody.closest(GVR.SELECTORS.inlineReplyRoot) ||
      composeBody.parentElement;

    if (scope) {
      const typeBtn = scope.querySelector(GVR.SELECTORS.replyTypeButton);
      const label = (
        typeBtn?.getAttribute('aria-label') ||
        typeBtn?.getAttribute('data-tooltip') ||
        ''
      ).toLowerCase();
      if (label.includes('forward')) return 'forward';
      if (label.includes('reply all')) return 'reply_all';
      if (label.includes('reply')) return 'reply';

      const subjectInput = scope.querySelector('input[name="subjectbox"]');
      if (subjectInput?.value?.toLowerCase().startsWith('fwd:')) {
        return 'forward';
      }

      // Multiple recipients in "To" / "Cc" suggests reply_all
      const recipientChips = scope.querySelectorAll('[data-hovercard-id], span[email]');
      if (recipientChips.length > 1) {
        return 'reply_all';
      }
    }

    return 'reply';
  };

  GVR.ComposeController = class ComposeController {
    constructor(composeBody) {
      this.body = composeBody;
      this.originalSnapshot = null;
      this.streamPlaceholder = null;
    }

    hasUndoSnapshot() {
      return this.originalSnapshot !== null;
    }

    captureOriginalSnapshotIfNeeded() {
      if (this.originalSnapshot !== null) return;
      this.originalSnapshot = Array.from(this.body.childNodes).map((node) => node.cloneNode(true));
    }

    clearPreviousGeneratedNodes() {
      this.body
        .querySelectorAll(`[${DRAFT_ATTR}], [${GENERATED_NODE_ATTR}]`)
        .forEach((node) => node.remove());
      this.streamPlaceholder = null;
    }

    findInsertionAnchor() {
      return this.body.querySelector(GVR.SELECTORS.quoteOrSignature) || this.body.firstChild;
    }

    dispatchInput() {
      this.body.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
    }

    beginStream() {
      this.captureOriginalSnapshotIfNeeded();
      this.clearPreviousGeneratedNodes();

      const placeholder = document.createElement('div');
      placeholder.setAttribute(DRAFT_ATTR, 'true');
      placeholder.style.whiteSpace = 'pre-wrap';

      const anchor = this.findInsertionAnchor();
      if (anchor) {
        this.body.insertBefore(placeholder, anchor);
      } else {
        this.body.appendChild(placeholder);
      }

      this.streamPlaceholder = placeholder;
    }

    appendStreamDelta(deltaText) {
      if (!this.streamPlaceholder) {
        this.beginStream();
      }
      this.streamPlaceholder.textContent += deltaText;
    }

    finalizeStream() {
      if (!this.streamPlaceholder) return;

      const fullText = (this.streamPlaceholder.textContent || '').replace(/\r\n/g, '\n').trim();
      const fragment = document.createDocumentFragment();
      const lines = fullText.split('\n');

      for (const line of lines) {
        const div = document.createElement('div');
        div.setAttribute(GENERATED_NODE_ATTR, 'true');
        if (line.trim() === '') {
          div.appendChild(document.createElement('br'));
        } else {
          div.textContent = line;
        }
        fragment.appendChild(div);
      }

      // Add a blank separator line before quoted text or signature if present
      if (this.body.querySelector(GVR.SELECTORS.quoteOrSignature)) {
        const spacer = document.createElement('div');
        spacer.setAttribute(GENERATED_NODE_ATTR, 'true');
        spacer.appendChild(document.createElement('br'));
        fragment.appendChild(spacer);
      }

      this.streamPlaceholder.replaceWith(fragment);
      this.streamPlaceholder = null;
      this.dispatchInput();
    }

    abortStream() {
      if (this.streamPlaceholder && !this.streamPlaceholder.textContent) {
        this.streamPlaceholder.remove();
      }
      this.streamPlaceholder = null;
    }

    undo() {
      if (this.originalSnapshot === null) return false;
      this.body.replaceChildren(...this.originalSnapshot.map((node) => node.cloneNode(true)));
      this.originalSnapshot = null;
      this.streamPlaceholder = null;
      this.dispatchInput();
      return true;
    }
  };
})();
