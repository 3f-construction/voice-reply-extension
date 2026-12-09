/**
 * Speech capture controller supporting two modes:
 *  - 'proxy': MediaRecorder audio capture transcribed via the Cloudflare Worker (/transcribe -> Whisper).
 *    Works in ALL Chromium browsers (Brave, Arc, Vivaldi, Chrome, Edge) with no Google Speech dependency.
 *  - 'web_speech': Browser Web Speech API fallback when running without a proxy (Chrome / Edge).
 */

(() => {
  const GVR = (globalThis.GmailVoiceReply = globalThis.GmailVoiceReply || {});

  const SILENCE_TIMEOUT_MS = 10_000;
  const MAX_DURATION_MS = 180_000; // 3 minutes
  const PREFERRED_MIME_TYPES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];

  function pickRecorderMimeType() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    for (const type of PREFERRED_MIME_TYPES) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  }

  function formatDuration(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = String(seconds % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = result.indexOf(',');
        resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(new Error('Failed to encode audio recording.'));
      reader.readAsDataURL(blob);
    });
  }

  GVR.SpeechController = class SpeechController {
    constructor({ lang = 'en-US', mode = 'web_speech', onStateChange, onTranscript, onError }) {
      this.lang = lang;
      this.mode = mode === 'proxy' ? 'proxy' : 'web_speech';
      this.onStateChange = onStateChange;
      this.onTranscript = onTranscript;
      this.onError = onError;

      this.SpeechRecognitionCtor =
        window.SpeechRecognition || window.webkitSpeechRecognition || null;
      this.permissionState = 'prompt';
      this.isListening = false;
      this.userStopped = false;

      // Web Speech state
      this.recognition = null;
      this.finalSegments = [];
      this.interimText = '';

      // Proxy MediaRecorder state
      this.mediaStream = null;
      this.mediaRecorder = null;
      this.audioChunks = [];
      this.recordTickTimer = null;
      this.recordStartedAt = 0;
      this.transcribeSessionId = 0;

      // Timers
      this.silenceTimer = null;
      this.maxDurationTimer = null;

      this.initPermissionWatcher();
    }

    isProxyMediaSupported() {
      return Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined');
    }

    isSupported() {
      if (this.mode === 'proxy') {
        return this.isProxyMediaSupported();
      }
      return Boolean(this.SpeechRecognitionCtor);
    }

    setMode(mode) {
      this.mode = mode === 'proxy' ? 'proxy' : 'web_speech';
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
      if (this.recordTickTimer) {
        clearInterval(this.recordTickTimer);
        this.recordTickTimer = null;
      }
    }

    stopMediaTracks() {
      if (this.mediaStream) {
        for (const track of this.mediaStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore track stop errors
          }
        }
        this.mediaStream = null;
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
        const msg =
          this.mode === 'proxy'
            ? 'Microphone recording (MediaRecorder) is unavailable in this browser.'
            : 'Chrome or Edge Web Speech API is required for voice capture without a proxy.';
        this.onError?.('UNSUPPORTED', msg);
        return false;
      }

      if (this.permissionState === 'denied') {
        this.onError?.(
          'MIC_BLOCKED',
          "Microphone access is blocked for mail.google.com. Click the site settings icon in your browser's address bar to allow the microphone, then click Retry."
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

      this.onStateChange?.('listening');

      if (this.mode === 'proxy') {
        this.startProxyRecording();
        return true;
      }

      this.resetSilenceTimer();
      return this.launchWebSpeechInstance();
    }

    async startProxyRecording() {
      const sessionId = ++this.transcribeSessionId;
      this.audioChunks = [];
      this.onTranscript?.(this.getFinalTranscript(), 'Starting microphone…');

      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (this.transcribeSessionId !== sessionId) return;
        this.forceStopInternal();
        const name = err?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          this.permissionState = 'denied';
          this.onError?.(
            'MIC_BLOCKED',
            'Microphone access is blocked for mail.google.com. Allow the microphone in your browser site settings (and macOS System Settings -> Privacy -> Microphone), then click Retry.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          this.onError?.('AUDIO_CAPTURE', 'No microphone was detected. Connect a microphone and try again.');
        } else {
          this.onError?.('AUDIO_CAPTURE', err?.message || 'Unable to access microphone.');
        }
        return;
      }

      // User cancelled or stopped while waiting for getUserMedia
      if (!this.isListening || this.userStopped || this.transcribeSessionId !== sessionId) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      this.mediaStream = stream;

      try {
        const mimeType = pickRecorderMimeType();
        const options = { audioBitsPerSecond: 32_000 };
        if (mimeType) options.mimeType = mimeType;

        const recorder = new MediaRecorder(stream, options);
        this.mediaRecorder = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            this.audioChunks.push(event.data);
          }
        };

        recorder.onerror = () => {
          if (this.transcribeSessionId !== sessionId) return;
          this.forceStopInternal();
          this.onError?.('AUDIO_CAPTURE', 'Audio recording failed. Please try again.');
        };

        recorder.onstop = () => {
          this.stopMediaTracks();
          this.mediaRecorder = null;
          if (this.transcribeSessionId !== sessionId) return;
          this.finishProxyTranscription(sessionId, recorder.mimeType || 'audio/webm');
        };

        this.recordStartedAt = Date.now();
        this.onTranscript?.(this.getFinalTranscript(), 'Recording 0:00… (click Stop when finished)');
        this.recordTickTimer = setInterval(() => {
          if (!this.isListening) return;
          const elapsed = Math.floor((Date.now() - this.recordStartedAt) / 1000);
          this.onTranscript?.(
            this.getFinalTranscript(),
            `Recording ${formatDuration(elapsed)}… (click Stop when finished)`
          );
        }, 500);

        recorder.start(250);
      } catch (err) {
        this.forceStopInternal();
        this.onError?.('SPEECH_ERROR', err?.message || 'Unable to start audio recorder.');
      }
    }

    async finishProxyTranscription(sessionId, mimeType) {
      const chunks = this.audioChunks;
      this.audioChunks = [];

      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < 200) {
        this.onTranscript?.(this.getFinalTranscript(), '');
        this.onStateChange?.('idle');
        if (!this.getFinalTranscript()) {
          this.onError?.('NO_SPEECH', "Didn't catch anything.");
        }
        return;
      }

      this.onStateChange?.('transcribing');
      this.onTranscript?.(this.getFinalTranscript(), 'Transcribing with Whisper…');

      try {
        const audioBase64 = await blobToBase64(blob);
        if (this.transcribeSessionId !== sessionId) return;

        const response = await chrome.runtime.sendMessage({
          type: 'TRANSCRIBE',
          audioBase64,
          lang: this.lang
        });

        if (this.transcribeSessionId !== sessionId) return;

        if (!response?.ok) {
          this.onTranscript?.(this.getFinalTranscript(), '');
          this.onStateChange?.('idle');
          this.onError?.(
            response?.code || 'TRANSCRIBE_ERROR',
            response?.message || 'Failed to transcribe audio.'
          );
          return;
        }

        const spoken = (response.text || '').trim();
        if (spoken) {
          this.finalSegments.push(spoken);
        }

        const finalText = this.getFinalTranscript();
        this.onTranscript?.(finalText, '');
        this.onStateChange?.('idle');

        if (!spoken && !finalText) {
          this.onError?.('NO_SPEECH', "Didn't catch anything.");
        }
      } catch (err) {
        if (this.transcribeSessionId !== sessionId) return;
        this.onTranscript?.(this.getFinalTranscript(), '');
        this.onStateChange?.('idle');
        this.onError?.('TRANSCRIBE_ERROR', err?.message || 'Failed to transcribe audio.');
      }
    }

    launchWebSpeechInstance() {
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
            this.onError?.(
              'SPEECH_NETWORK',
              'Browser speech service unreachable (common in Brave/Arc). Configure a Backend Proxy URL in Options to use Whisper transcription.'
            );
          } else if (code === 'no-speech') {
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
            this.launchWebSpeechInstance();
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
      this.isListening = false;
      this.clearTimers();

      if (this.mode === 'proxy') {
        this.onStateChange?.('transcribing');
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
          try {
            this.mediaRecorder.stop();
          } catch {
            this.forceStopInternal();
            this.onStateChange?.('idle');
          }
        } else {
          // Stopped before MediaRecorder finished initializing
          this.transcribeSessionId++;
          this.stopMediaTracks();
          this.onTranscript?.(this.getFinalTranscript(), '');
          this.onStateChange?.('idle');
        }
        return;
      }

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
      this.transcribeSessionId++;
      this.clearTimers();

      if (this.mediaRecorder) {
        this.mediaRecorder.ondataavailable = null;
        this.mediaRecorder.onerror = null;
        this.mediaRecorder.onstop = null;
        if (this.mediaRecorder.state !== 'inactive') {
          try {
            this.mediaRecorder.stop();
          } catch {
            // Ignore recorder stop errors
          }
        }
        this.mediaRecorder = null;
      }
      this.audioChunks = [];
      this.stopMediaTracks();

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
