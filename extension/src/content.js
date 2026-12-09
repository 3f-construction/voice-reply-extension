/**
 * Content script orchestrator: MutationObserver, SPA navigation cleanup, and per-compose sessions (Spec v1.2).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const ATTACHED_ATTR = 'data-vr-attached';
  const activeSessions = new Set();

  let cachedLang = 'en-US';
  let cachedTokenBudget = 12000;
  let cachedUserName = '';
  let cachedHasProxy = false;

  async function refreshRuntimePrefs() {
    try {
      const prefs = await chrome.storage.sync.get({
        speechLang: 'en-US',
        tokenBudget: 12000,
        userName: '',
        proxyUrl: ''
      });
      cachedLang = prefs.speechLang || 'en-US';
      cachedTokenBudget = Number(prefs.tokenBudget) || 12000;
      cachedUserName = (prefs.userName || '').trim();
      cachedHasProxy = Boolean((prefs.proxyUrl || '').trim());
      for (const session of activeSessions) {
        session.updateRuntimePrefs(cachedLang, cachedHasProxy);
      }
    } catch {
      // Ignore storage read errors during extension reload
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.speechLang) cachedLang = changes.speechLang.newValue || 'en-US';
    if (changes.tokenBudget) cachedTokenBudget = Number(changes.tokenBudget.newValue) || 12000;
    if (changes.userName) cachedUserName = (changes.userName.newValue || '').trim();
    if (changes.proxyUrl) cachedHasProxy = Boolean((changes.proxyUrl.newValue || '').trim());
    for (const session of activeSessions) {
      session.updateRuntimePrefs(cachedLang, cachedHasProxy);
    }
  });

  // Track Reply / Reply All / Forward clicks
  document.addEventListener(
    'click',
    (event) => {
      const trigger = event.target?.closest?.(GVR.SELECTORS.replyTriggerButtons);
      if (!trigger) return;
      const label = (
        trigger.getAttribute('aria-label') ||
        trigger.getAttribute('data-tooltip') ||
        ''
      ).toLowerCase();
      if (label.includes('forward')) GVR.recordReplyIntent('forward');
      else if (label.includes('reply all')) GVR.recordReplyIntent('reply_all');
      else if (label.includes('reply')) GVR.recordReplyIntent('reply');
    },
    true
  );

  // Track Gmail keyboard shortcuts (r = reply, a = reply all, f = forward) when not typing
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || event.target?.isContentEditable) return;
      const key = event.key?.toLowerCase();
      if (key === 'r') GVR.recordReplyIntent('reply');
      else if (key === 'a') GVR.recordReplyIntent('reply_all');
      else if (key === 'f') GVR.recordReplyIntent('forward');
    },
    true
  );

  class ComposeSession {
    constructor(composeBody) {
      this.composeBody = composeBody;
      this.compose = new GVR.ComposeController(composeBody);
      this.port = null;
      this.replyType = GVR.detectReplyType(composeBody);

      this.toolbar = new GVR.VoiceToolbar({
        onToggleMic: () => this.handleToggleMic(),
        onGenerate: () => this.handleGenerate(),
        onUndo: () => this.handleUndo(),
        onClear: () => this.handleClear(),
        onOpenOptions: () => chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' })
      });

      this.speech = new GVR.SpeechController({
        lang: cachedLang,
        mode: cachedHasProxy ? 'proxy' : 'web_speech',
        onStateChange: (state) => this.handleSpeechState(state),
        onTranscript: (finalText, interimText) => {
          this.toolbar.setTranscript(finalText, interimText);
        },
        onError: (code, message) => this.handleSpeechError(code, message)
      });

      if (!this.speech.isSupported()) {
        this.toolbar.disableMicUnsupported();
        this.toolbar.setStatus('error', 'Unsupported');
        this.toolbar.showError(
          cachedHasProxy
            ? 'Microphone recording is unavailable in this browser.'
            : 'Configure a Backend Proxy URL in Options (or use Chrome/Edge) for voice capture.'
        );
      }
    }

    findMountPoint() {
      let anchor = this.composeBody;
      let candidate = this.composeBody.parentElement;

      // Climb out of Gmail's internal editor wrappers (.Ar.Au, .Ap, positioned/grid/row-flex
      // containers) so the toolbar sits above the compose area instead of overlapping
      // Gmail's cursor and "Press / for Help me write" overlay.
      for (let depth = 0; depth < 6 && candidate; depth++) {
        const tag = candidate.tagName;
        if (tag === 'BODY' || tag === 'FORM' || tag === 'TR' || tag === 'TBODY' || tag === 'TABLE') {
          break;
        }

        if (
          candidate.querySelector(GVR.SELECTORS.replyTypeButton) ||
          candidate.querySelector('input[name="subjectbox"]') ||
          candidate.querySelector('div[role="button"][data-tooltip*="Send" i]')
        ) {
          break;
        }

        const parentOfCandidate = candidate.parentElement;
        if (!parentOfCandidate) break;
        const parentTag = parentOfCandidate.tagName;
        if (parentTag === 'TR' || parentTag === 'TBODY' || parentTag === 'TABLE') {
          break;
        }

        const isKnownEditorWrapper =
          candidate.classList.contains('Ar') ||
          candidate.classList.contains('Au') ||
          candidate.classList.contains('Ap') ||
          candidate.classList.contains('Am');

        const style = window.getComputedStyle(candidate);
        const isStackingOrRowWrapper =
          style.position === 'relative' ||
          style.display === 'grid' ||
          style.display === 'inline-grid' ||
          (style.display === 'flex' && style.flexDirection.startsWith('row'));

        if (isKnownEditorWrapper || isStackingOrRowWrapper) {
          anchor = candidate;
          candidate = parentOfCandidate;
          continue;
        }

        break;
      }

      return { parent: anchor.parentElement, beforeNode: anchor };
    }

    mount() {
      const { parent, beforeNode } = this.findMountPoint();
      if (!parent) return false;
      parent.insertBefore(this.toolbar.getElement(), beforeNode);
      return true;
    }

    updateRuntimePrefs(lang, hasProxy) {
      this.speech.setLanguage(lang);
      this.speech.setMode(hasProxy ? 'proxy' : 'web_speech');
    }

    handleToggleMic() {
      if (this.speech.isListening) {
        this.speech.stop();
      } else {
        this.toolbar.setListening(true);
        const started = this.speech.start(this.toolbar.getTranscript());
        if (!started) {
          this.toolbar.setListening(false);
        }
      }
    }

    handleSpeechState(state) {
      if (state === 'listening') {
        this.toolbar.setListening(true);
        this.toolbar.setStatus('listening', 'Listening');
      } else if (state === 'transcribing') {
        this.toolbar.setListening(false);
        this.toolbar.setStatus('drafting', 'Transcribing');
      } else {
        this.toolbar.setListening(false);
        if (!this.toolbar.isDrafting) {
          this.toolbar.setStatus('idle', 'Ready');
        }
      }
    }

    handleSpeechError(code, message) {
      this.toolbar.setListening(false);
      this.toolbar.setStatus('error', code === 'NO_SPEECH' ? 'No speech' : 'Error');
      this.toolbar.showError(message, {
        showOptions: code === 'AUTH_ERROR' || code === 'NO_PROXY' || code === 'SPEECH_NETWORK',
        showRetry: code !== 'AUTH_ERROR' && code !== 'NO_PROXY' && code !== 'NO_SPEECH',
        retryHandler: () => this.handleToggleMic()
      });
    }

    findScrollContainer() {
      let node = this.composeBody.parentElement;
      while (node && node !== document.body && node !== document.documentElement) {
        const overflowY = window.getComputedStyle(node).overflowY;
        if (
          (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
          node.scrollHeight > node.clientHeight + 1
        ) {
          return node;
        }
        node = node.parentElement;
      }
      return document.scrollingElement || document.documentElement;
    }

    preserveScrollPosition(fn) {
      const scrollEl = this.findScrollContainer();
      const savedScrollTop = scrollEl ? scrollEl.scrollTop : null;
      const result = fn();
      if (scrollEl && savedScrollTop !== null) {
        const restore = () => {
          if (Math.abs(scrollEl.scrollTop - savedScrollTop) > 2) {
            scrollEl.scrollTop = savedScrollTop;
          }
        };
        restore();
        requestAnimationFrame(restore);
      }
      return result;
    }

    async handleGenerate() {
      const spokenIntent = this.toolbar.getTranscript();
      if (!spokenIntent) return;

      this.abortActiveStream();
      this.toolbar.setDrafting(true);
      this.toolbar.setStatus('drafting', 'Drafting');

      const threadResult = await GVR.readThreadContext(cachedTokenBudget);
      this.toolbar.setNoThreadContext(!threadResult.ok);

      const userName = cachedUserName || GVR.getLoggedInUserName() || 'User';
      this.replyType = GVR.detectReplyType(this.composeBody) || this.replyType;

      this.preserveScrollPosition(() => {
        this.compose.beginStream();
      });
      this.toolbar.setCanUndo(this.compose.hasUndoSnapshot());

      const port = chrome.runtime.connect({ name: 'draft' });
      this.port = port;

      port.onMessage.addListener((msg) => {
        if (this.port !== port) return;

        if (msg.type === 'DELTA') {
          this.compose.appendStreamDelta(msg.text);
        } else if (msg.type === 'DONE') {
          this.preserveScrollPosition(() => {
            this.compose.finalizeStream();
          });
          this.toolbar.setDrafting(false);
          this.toolbar.setCanUndo(this.compose.hasUndoSnapshot());
          this.toolbar.setStatus('done', 'Done');
          this.disconnectPort();
        } else if (msg.type === 'ERROR') {
          this.compose.abortStream();
          this.toolbar.setDrafting(false);
          this.toolbar.setStatus('error', 'Error');
          this.toolbar.showError(msg.message || 'Failed to generate draft.', {
            showOptions: msg.code === 'AUTH_ERROR',
            showRetry: msg.code !== 'AUTH_ERROR',
            retryHandler: () => this.handleGenerate()
          });
          this.disconnectPort();
        }
      });

      port.onDisconnect.addListener(() => {
        if (this.port === port) {
          this.port = null;
          if (this.toolbar.isDrafting) {
            this.compose.abortStream();
            this.toolbar.setDrafting(false);
            this.toolbar.setStatus('error', 'Disconnected');
          }
        }
      });

      port.postMessage({
        type: 'GENERATE',
        threadText: threadResult.threadText,
        replyType: this.replyType,
        userName,
        spokenIntent
      });
    }

    handleUndo() {
      const restored = this.preserveScrollPosition(() => this.compose.undo());
      this.toolbar.setCanUndo(this.compose.hasUndoSnapshot());
      if (restored) {
        this.toolbar.setStatus('idle', 'Restored');
      }
    }

    handleClear() {
      this.speech.forceStopInternal();
      this.abortActiveStream();
      this.toolbar.clearTranscript();
    }

    abortActiveStream() {
      if (this.port) {
        try {
          this.port.postMessage({ type: 'CANCEL' });
        } catch {
          // Ignore closed port
        }
        this.disconnectPort();
      }
      this.compose.abortStream();
      if (this.toolbar.isDrafting) {
        this.toolbar.setDrafting(false);
        this.toolbar.setStatus('idle', 'Cancelled');
      }
    }

    disconnectPort() {
      if (!this.port) return;
      try {
        this.port.disconnect();
      } catch {
        // Ignore already disconnected port
      }
      this.port = null;
    }

    isConnected() {
      return document.contains(this.composeBody);
    }

    destroy() {
      this.speech.destroy();
      this.abortActiveStream();
      this.toolbar.destroy();
      activeSessions.delete(this);
    }
  }

  function scanForComposeSurfaces() {
    // Clean up sessions whose compose windows closed
    for (const session of Array.from(activeSessions)) {
      if (!session.isConnected()) {
        session.destroy();
      }
    }

    try {
      const bodies = GVR.queryAllFirstMatch(document, GVR.SELECTORS.composeBody);
      for (const body of bodies) {
        if (body.hasAttribute(ATTACHED_ATTR)) continue;
        if (!GVR.isReplyOrForwardCompose(body)) continue;

        body.setAttribute(ATTACHED_ATTR, 'true');
        const session = new ComposeSession(body);
        if (session.mount()) {
          activeSessions.add(session);
        } else {
          body.removeAttribute(ATTACHED_ATTR);
        }
      }
    } catch (err) {
      console.warn('[Gmail Voice Reply] Failed to attach toolbar:', err);
    }
  }

  let debounceTimer = null;
  function scheduleScan() {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(scanForComposeSurfaces, { timeout: 300 });
      } else {
        scanForComposeSurfaces();
      }
    }, 200);
  }

  function handleNavigationChange() {
    GVR.invalidateThreadCache();
    for (const session of activeSessions) {
      session.abortActiveStream();
    }
    scheduleScan();
  }

  window.addEventListener('hashchange', handleNavigationChange);
  window.addEventListener('popstate', handleNavigationChange);

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.body, { childList: true, subtree: true });

  refreshRuntimePrefs().then(scanForComposeSurfaces);
})();
