/**
 * Web Speech API controller with ~60s continuous restart loop, silence & max-duration caps (Spec v1.2, Section 3 & Dev Note F).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const SILENCE_TIMEOUT_MS = 10_000;
  const MAX_DURATION_MS = 180_000; // 3 minutes

  GVR.SpeechController = class SpeechController {
    constructor({ lang = 'en-US', onStateChange, onTranscript, onError }) {
      this.lang = lang;
      this.onStateChange = onStateChange;
      this.onTranscript = onTranscript;
      this.onError = onError;

      this.SpeechRecognitionCtor =
        window.SpeechRecognition || window.webkitSpeechRecognition || null;
      this.permissionState = 'prompt';
      this.isListening = false;
      this.userStopped = false;
      this.recognition = null;
      this.finalSegments = [];
      this.interimText = '';
      this.silenceTimer = null;
      this.maxDurationTimer = null;

      this.initPermissionWatcher();
    }

    isSupported() {
      return Boolean(this.SpeechRecognitionCtor);
    }

    setLanguage(lang) {
      this.lang = lang || 'en-US';
    }

    async initPermissionWatcher() {
      if (!navigator.permissions?.query) return;
      try {
        const status = await navigator.permissions.query({ name: 'microphone' });
        this.permissionState = status.state;
        status.onchange = () => {
          this.permissionState = status.state;
        };
      } catch {
        // Ignore browsers where microphone permission query is unsupported
      }
    }

    clearTimers() {
      if (this.silenceTimer) {
        clearTimeout(this.silenceTimer);
        this.silenceTimer = null;
      }
      if (this.maxDurationTimer) {
        clearTimeout(this.maxDurationTimer);
        this.maxDurationTimer = null;
      }
    }

    resetSilenceTimer() {
      if (this.silenceTimer) clearTimeout(this.silenceTimer);
      this.silenceTimer = setTimeout(() => {
        if (this.isListening) {
          this.stop();
        }
      }, SILENCE_TIMEOUT_MS);
    }

    /**
     * Must be invoked synchronously inside the Mic button click handler.
     */
    start(existingTranscript = '') {
      if (!this.isSupported()) {
        this.onError?.('UNSUPPORTED', 'Chrome or Edge Web Speech API is required for voice capture.');
        return false;
      }

      if (this.permissionState === 'denied') {
        this.onError?.(
          'MIC_BLOCKED',
          'Microphone access is blocked for mail.google.com. Click the site settings icon in Chrome\'s address bar to allow the microphone, then click Retry.'
        );
        return false;
      }

      this.userStopped = false;
      this.isListening = true;
      this.finalSegments = existingTranscript.trim() ? [existingTranscript.trim()] : [];
      this.interimText = '';

      this.clearTimers();
      this.maxDurationTimer = setTimeout(() => {
        if (this.isListening) {
          this.stop();
        }
      }, MAX_DURATION_MS);

      this.resetSilenceTimer();
      this.onStateChange?.('listening');

      return this.launchInstance();
    }

    launchInstance() {
      try {
        const recognition = new this.SpeechRecognitionCtor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = this.lang;

        let lastProcessedIndex = 0;

        recognition.onresult = (event) => {
          this.resetSilenceTimer();
          let currentInterim = '';

          for (let i = Math.max(event.resultIndex, lastProcessedIndex); i < event.results.length; i++) {
            const result = event.results[i];
            const transcript = (result[0]?.transcript || '').trim();
            if (!transcript) continue;

            if (result.isFinal) {
              this.finalSegments.push(transcript);
              lastProcessedIndex = i + 1;
            } else {
              currentInterim += (currentInterim ? ' ' : '') + transcript;
            }
          }

          this.interimText = currentInterim;
          this.onTranscript?.(this.getFinalTranscript(), this.interimText);
        };

        recognition.onerror = (event) => {
          const code = event.error;
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            this.permissionState = 'denied';
            this.forceStopInternal();
            this.onError?.(
              'MIC_BLOCKED',
              'Microphone access is blocked for mail.google.com. Allow the microphone in Chrome site settings for mail.google.com, then click Retry.'
            );
          } else if (code === 'audio-capture') {
            this.forceStopInternal();
            this.onError?.('AUDIO_CAPTURE', 'No microphone was detected. Connect a microphone and try again.');
          } else if (code === 'network') {
            this.forceStopInternal();
            this.onError?.('SPEECH_NETWORK', 'Speech service unreachable. Check your internet connection.');
          } else if (code === 'no-speech') {
            // Let silence timer or stop flow handle empty transcript gracefully
            if (!this.getFinalTranscript() && !this.interimText) {
              this.forceStopInternal();
              this.onError?.('NO_SPEECH', "Didn't catch anything.");
            }
          } else if (code === 'aborted') {
            if (!this.userStopped) {
              this.forceStopInternal();
            }
          }
        };

        recognition.onend = () => {
          // Chrome drops continuous sessions silently after ~60s; restart seamlessly if still active
          if (this.isListening && !this.userStopped) {
            this.launchInstance();
            return;
          }

          this.clearTimers();
          this.isListening = false;
          this.recognition = null;

          const finalText = this.getFinalTranscript();
          this.interimText = '';
          this.onTranscript?.(finalText, '');

          if (!finalText) {
            this.onStateChange?.('idle');
            this.onError?.('NO_SPEECH', "Didn't catch anything.");
          } else {
            this.onStateChange?.('idle');
          }
        };

        this.recognition = recognition;
        recognition.start();
        return true;
      } catch (err) {
        this.forceStopInternal();
        this.onError?.('SPEECH_ERROR', err?.message || 'Unable to start speech recognition.');
        return false;
      }
    }

    stop() {
      if (!this.isListening) return;
      this.userStopped = true;
      this.clearTimers();
      this.onStateChange?.('transcribing');
      try {
        this.recognition?.stop();
      } catch {
        this.forceStopInternal();
        this.onStateChange?.('idle');
      }
    }

    forceStopInternal() {
      this.userStopped = true;
      this.isListening = false;
      this.clearTimers();
      if (this.recognition) {
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        try {
          this.recognition.abort();
        } catch {
          // Ignore abort errors
        }
      }
      this.recognition = null;
      this.interimText = '';
    }

    getFinalTranscript() {
      return this.finalSegments.join(' ').replace(/\s+/g, ' ').trim();
    }

    destroy() {
      this.forceStopInternal();
    }
  };
})();
