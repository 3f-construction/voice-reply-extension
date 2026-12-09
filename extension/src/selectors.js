/**
 * Centralized Gmail DOM selectors (Spec v1.2, Developer Notes A & B).
 * Keep all Gmail-specific selectors here so DOM churn can be hot-fixed in one file.
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  GVR.SELECTORS = {
    // Thread reading
    subject: ['h2[data-thread-perm-id]', 'h2.hP'],
    messageContainers: ['div[data-message-id]', 'div.adn.ads'],
    sender: 'span[email]',
    date: ['span.g3[title]', 'span[title]'],
    messageBody: 'div.a3s',
    stripFromBody: ['.gmail_quote', '.gmail_signature', 'blockquote', '.gmail_extra'],
    expandAllButtons: [
      'button[aria-label*="Expand all" i]',
      '[data-tooltip*="Expand all" i]',
      'span[role="button"][aria-label*="Expand all" i]'
    ],

    // Compose detection and insertion
    composeBody: [
      'div[contenteditable="true"][role="textbox"][aria-label="Message Body"]',
      'div.Am.Al.editable[contenteditable="true"]'
    ],
    composeDialog: 'div[role="dialog"]',
    composeForm: 'form',
    inlineReplyRoot: 'table.aoP, div.M9, div.ip.adB',
    quoteOrSignature: '.gmail_quote, .gmail_quote_container, .gmail_signature, div[data-smartmail="gmail_signature"]',
    replyTypeButton: '[data-tooltip*="Type of response" i], [aria-label*="Type of response" i]',
    replyTriggerButtons:
      '[data-tooltip^="Reply"], [aria-label^="Reply"], [data-tooltip^="Forward"], [aria-label^="Forward"]',

    // Account name fallback
    accountButton: 'a[aria-label*="Google Account:" i], a[aria-label*="@"]'
  };

  GVR.queryFirst = function queryFirst(root, selectorList) {
    const list = Array.isArray(selectorList) ? selectorList : [selectorList];
    for (const sel of list) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  };

  GVR.queryAllFirstMatch = function queryAllFirstMatch(root, selectorList) {
    const list = Array.isArray(selectorList) ? selectorList : [selectorList];
    for (const sel of list) {
      const nodes = root.querySelectorAll(sel);
      if (nodes.length > 0) return Array.from(nodes);
    }
    return [];
  };
})();
