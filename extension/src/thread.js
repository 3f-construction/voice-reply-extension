/**
 * Thread context scraper, cleanup, and token-budget trimmer (Spec v1.2, Section 4 & Dev Notes A, E).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const CHARS_PER_TOKEN = 4;
  const OLDER_MSG_CHAR_LIMIT = 500;
  const TRIM_MARKER = ' […trimmed]';

  const DISCLAIMER_PATTERNS = [
    /\n+(?:CONFIDENTIALITY NOTICE|DISCLAIMER|IMPORTANT NOTICE|PRIVILEGED AND CONFIDENTIAL)[\s\S]{120,}$/i,
    /\n+This email(?: and any attachments?)? (?:is|are) confidential[\s\S]{100,}$/i,
    /\n+The information contained in this (?:email|message|transmission)[\s\S]{100,}$/i
  ];

  function detectLoggedInUserName() {
    const btn = document.querySelector(GVR.SELECTORS.accountButton);
    const label = btn?.getAttribute('aria-label') || '';
    // Typical format: "Google Account: Jane Doe (jane@example.com)"
    const match = label.match(/Google Account:\s*([^(\n]+?)\s*\(/i);
    if (match?.[1]) return match[1].trim();
    return '';
  }

  function detectLoggedInUserEmail() {
    const btn = document.querySelector(GVR.SELECTORS.accountButton);
    const label = btn?.getAttribute('aria-label') || '';
    const match = label.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    return match?.[1]?.toLowerCase() || '';
  }

  function cleanBodyElement(bodyEl) {
    if (!bodyEl) return '';
    const clone = bodyEl.cloneNode(true);
    for (const sel of GVR.SELECTORS.stripFromBody) {
      clone.querySelectorAll(sel).forEach((node) => node.remove());
    }
    let text = (clone.innerText || clone.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    // Strip standard "-- \n" email signatures
    const sigIdx = text.search(/\n--\s*\n/);
    if (sigIdx !== -1) {
      text = text.slice(0, sigIdx).trim();
    }

    for (const pattern of DISCLAIMER_PATTERNS) {
      text = text.replace(pattern, '').trim();
    }

    return text;
  }

  function cleanQuoteFallback(bodyEl) {
    if (!bodyEl) return '';
    const quoteEl = bodyEl.querySelector('.gmail_quote, blockquote');
    if (!quoteEl) return '';
    const text = (quoteEl.innerText || quoteEl.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text) return '';
    const limit = 4000;
    return text.length > limit ? text.slice(0, limit).trimEnd() + TRIM_MARKER : text;
  }

  function formatThread(subject, messages) {
    const lines = [`Subject: ${subject || '(No subject)'}`];
    messages.forEach((msg, idx) => {
      const fromPart = msg.email ? `${msg.name} <${msg.email}>` : msg.name || 'Unknown';
      lines.push(`[${idx + 1}] From: ${fromPart} | Date: ${msg.date || 'Unknown'}`);
      lines.push(msg.body || '(Empty message)');
    });
    return lines.join('\n');
  }

  function applyTokenBudget(subject, rawMessages, tokenBudget, userEmail) {
    const maxChars = Math.max(1000, (Number(tokenBudget) || 12000) * CHARS_PER_TOKEN);
    const messages = rawMessages.map((m) => ({ ...m }));

    if (formatThread(subject, messages).length <= maxChars) {
      return formatThread(subject, messages);
    }

    // Identify protected indices: newest message + user's most recent message
    const newestIdx = messages.length - 1;
    let userLatestIdx = -1;
    if (userEmail) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].email?.toLowerCase() === userEmail) {
          userLatestIdx = i;
          break;
        }
      }
    }

    // Step 3: Truncate older non-protected messages to 500 chars
    for (let i = 0; i < messages.length; i++) {
      if (i === newestIdx || i === userLatestIdx) continue;
      if (messages[i].body.length > OLDER_MSG_CHAR_LIMIT) {
        messages[i].body = messages[i].body.slice(0, OLDER_MSG_CHAR_LIMIT).trimEnd() + TRIM_MARKER;
      }
    }

    if (formatThread(subject, messages).length <= maxChars) {
      return formatThread(subject, messages);
    }

    // Step 4: Drop oldest non-protected messages first
    const kept = messages.map((m, idx) => ({
      ...m,
      protected: idx === newestIdx || idx === userLatestIdx
    }));

    while (kept.length > 1 && formatThread(subject, kept).length > maxChars) {
      const dropIdx = kept.findIndex((m) => !m.protected);
      if (dropIdx !== -1) {
        kept.splice(dropIdx, 1);
      } else {
        // Even protected messages exceed budget; trim the older protected one
        kept[0].body = kept[0].body.slice(0, OLDER_MSG_CHAR_LIMIT).trimEnd() + TRIM_MARKER;
        if (formatThread(subject, kept).length > maxChars) {
          kept.shift();
        }
      }
    }

    return formatThread(subject, kept);
  }

  let cachedHash = null;
  let cachedResult = null;

  GVR.invalidateThreadCache = function invalidateThreadCache() {
    cachedHash = null;
    cachedResult = null;
  };

  GVR.getLoggedInUserName = detectLoggedInUserName;

  GVR.readThreadContext = async function readThreadContext(tokenBudget = 12000) {
    const currentHash = window.location.hash;
    if (cachedHash === currentHash && cachedResult) {
      return cachedResult;
    }

    // Do NOT click Gmail's "Expand all" button — doing so focuses the top of the
    // thread and expands older messages above the compose box, scrolling the user away.
    // Instead, read all currently expanded messages plus any collapsed preview snippets
    // and quoted history from the latest message.
    const subjectEl = GVR.queryFirst(document, GVR.SELECTORS.subject);
    const subject = (subjectEl?.textContent || '').trim();
    const legacyThreadId = subjectEl?.getAttribute('data-legacy-thread-id') || '';

    const containers = GVR.queryAllFirstMatch(document, GVR.SELECTORS.messageContainers);
    const messages = [];
    let expandedCount = 0;
    let lastExpandedBodyEl = null;

    for (const container of containers) {
      const senderEl = container.querySelector(GVR.SELECTORS.sender);
      const email = senderEl?.getAttribute('email') || '';
      const name = (senderEl?.textContent || email || 'Unknown').trim();
      const dateEl = GVR.queryFirst(container, GVR.SELECTORS.date);
      const date = (dateEl?.getAttribute('title') || dateEl?.textContent || '').trim();

      const bodyEl = container.querySelector(GVR.SELECTORS.messageBody);
      if (bodyEl) {
        expandedCount++;
        lastExpandedBodyEl = bodyEl;
        const body = cleanBodyElement(bodyEl);
        messages.push({ name, email, date, body });
      } else {
        const snippet = (container.querySelector('.iA.g6, .y2')?.textContent || '').trim();
        if (snippet) {
          messages.push({ name, email, date, body: `${snippet} [collapsed preview]` });
        }
      }
    }

    // If older messages remain collapsed, include a bounded slice of quoted thread history
    // from the latest expanded message so Claude still sees prior context.
    const hasCollapsedMessages =
      Boolean(GVR.queryFirst(document, GVR.SELECTORS.expandAllButtons)) ||
      expandedCount < containers.length;
    if (hasCollapsedMessages && lastExpandedBodyEl) {
      const quoteExcerpt = cleanQuoteFallback(lastExpandedBodyEl);
      if (quoteExcerpt) {
        messages.unshift({
          name: 'Earlier thread (quoted)',
          email: '',
          date: '',
          body: quoteExcerpt
        });
      }
    }

    if (messages.length === 0) {
      return {
        ok: false,
        threadText: '',
        legacyThreadId,
        messageCount: 0
      };
    }

    const userEmail = detectLoggedInUserEmail();
    const threadText = applyTokenBudget(subject, messages, tokenBudget, userEmail);
    const result = {
      ok: true,
      threadText,
      legacyThreadId,
      messageCount: messages.length
    };

    cachedHash = currentHash;
    cachedResult = result;
    return result;
  };
})();
