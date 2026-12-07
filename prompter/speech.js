/* Speech recognition (Web Speech API) + speech output (native SpeechSynthesis, optional ElevenLabs via own server). */
(function (root) {
  'use strict';

  const SR = root.SpeechRecognition || root.webkitSpeechRecognition || null;
  const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_STANDALONE = (root.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

  const ERR_TEXT = {
    'not-allowed': 'Немає доступу до мікрофона або розпізнавання мовлення. iPhone: Параметри → Safari → Мікрофон → Дозволити; також увімкніть Параметри → Siri і Параметри → Загальні → Клавіатура → Диктування.',
    'service-not-allowed': 'Розпізнавання мовлення вимкнене. Увімкніть Siri та Диктування (Параметри → Загальні → Клавіатура → Увімкнути диктування) і перезавантажте сторінку.',
    'language-not-supported': 'Цей браузер не підтримує розпізнавання української (uk-UA). Перевірте, що українська додана в мови диктування.',
    'audio-capture': 'Мікрофон тимчасово зайнятий (iOS ще не звільнив звук після підказки). Пробую знову…',
    'network': 'Розпізнавання мовлення потребує інтернету (Apple/Google обробляють аудіо на своїх серверах).',
    'start-failed': 'Не вдалося запустити розпізнавання. Торкніться екрана, щоб продовжити.',
    'unsupported': 'Цей браузер не підтримує розпізнавання мовлення. На iPhone відкрийте сторінку в Safari (не з ярлика на головному екрані).'
  };
  // Fatal only before the mic has ever worked. Once listening worked, iOS reports
  // 'audio-capture' / 'not-allowed' transiently (e.g. right after a prompt plays) — we retry instead.
  const FATAL = new Set(['not-allowed', 'service-not-allowed', 'language-not-supported', 'audio-capture']);
  const FILLERS = new Set(['е', 'ее', 'еее', 'ееее', 'е-е', 'ем', 'емм', 'ммм', 'мм', 'м', 'а', 'аа', 'ааа', 'ну', 'ой', 'хм', 'гм', 'угу', 'ага', 'ам', 'ем-м', 'еем']);
  function wordsOf(s) { return (String(s).toLowerCase().match(/[a-zа-яіїєґ0-9'’ʼ-]+/g) || []); }
  function newRealWords(prev, cur) {
    const a = wordsOf(prev), b = wordsOf(cur);
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;   // common prefix
    return b.slice(i).filter(w => !FILLERS.has(w.replace(/-/g, '')) && !FILLERS.has(w)).length;
  }

  class Recognizer {
    constructor(opts) {
      this.lang = opts.lang || 'uk-UA';
      this.onText = opts.onText || (() => {});        // (sessionId, text, isFinalSession)
      this.onActivity = opts.onActivity || (() => {});
      this.onError = opts.onError || (() => {});
      this.onState = opts.onState || (() => {});
      this.onNeedGesture = opts.onNeedGesture || (() => {});
      this.want = false; this.suspended = false; this.rec = null; this.running = false;
      this.session = 0; this.lastEventAt = 0; this.restartFails = 0;
      this._watch = setInterval(() => this._watchdog(), 1000);
    }
    static supported() { return !!SR; }

    start() { this.want = true; this.suspended = false; this.restartFails = 0; this.errStreak = 0; this._startOne(); }
    stop() { this.want = false; this._kill(); this.onState('off'); }
    suspend() { this.suspended = true; this._kill(); this.onState('paused'); }
    resume() { this.suspended = false; if (this.want) this._startOne(); }

    _kill() {
      const r = this.rec; this.rec = null; this.running = false;
      if (r) { r.onresult = r.onend = r.onerror = r.onstart = null; try { r.abort(); } catch (e) {} }
      this.onText(this.session, null, true); // close the session (commit what we had)
    }

    _startOne() {
      if (!SR) { this.onError('unsupported', ERR_TEXT.unsupported, true); return; }
      if (this.rec || !this.want || this.suspended) return;
      const r = new SR();
      r.lang = this.lang;
      r.interimResults = true;
      // iOS: continuous mode is unreliable (stops delivering results); short sessions + auto-restart instead.
      r.continuous = !IS_IOS;
      r.maxAlternatives = 1;
      const id = ++this.session;
      this.rec = r;
      this.lastEventAt = Date.now();
      this._lastTxt = '';
      r.onstart = () => { this.running = true; this.everListened = true; this.lastError = null; this.restartFails = 0; this.lastEventAt = Date.now(); this.onState('listening'); };
      r.onresult = (e) => {
        if (this.rec !== r) return;
        this.lastEventAt = Date.now(); this.errStreak = 0;
        let txt = '';
        for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript + ' ';
        txt = txt.replace(/\s+/g, ' ').trim();
        if (!txt) return;
        // iOS keeps re-sending the same transcript during silence and turns "е-е" into words:
        // only real new words count as speech, otherwise the pause is never detected.
        const prev = this._lastTxt || '';
        this._lastTxt = txt;
        if (txt === prev) return;
        const meaningful = newRealWords(prev, txt) > 0;
        if (meaningful) this.onActivity();
        this.onText(id, txt, false, meaningful);
      };
      r.onerror = (e) => {
        if (this.rec !== r) return;
        const code = e.error || 'unknown';
        if (code === 'no-speech' || code === 'aborted') return; // normal; onend restarts
        this.errStreak = (this.errStreak || 0) + 1;
        this.lastError = code;
        if (FATAL.has(code) && !this.everListened) { this.want = false; this.onError(code, ERR_TEXT[code] || code, true); }
        else if (this.errStreak >= 3) this.onError(code, ERR_TEXT[code] || ('Помилка розпізнавання: ' + code), false);
        // first 1-2 transient errors: silent retry (onend restarts with a back-off)
      };
      r.onend = () => {
        if (this.rec !== r) return;
        this.rec = null; this.running = false;
        this.onText(id, null, true);
        if (this.want && !this.suspended && (this.errStreak || 0) >= 3) {
          // repeated errors (e.g. no network): stop hammering, ask for a tap
          this.errStreak = 0; this.suspended = true; this.onState('paused'); this.onNeedGesture();
          return;
        }
        if (this.want && !this.suspended) setTimeout(() => this._startOne(), (this.errStreak ? 600 * this.errStreak : (IS_IOS ? 150 : 250)));
        else this.onState(this.want ? 'paused' : 'off');
      };
      try { r.start(); }
      catch (err) {
        this.rec = null;
        this.restartFails++;
        if (this.restartFails >= 2) { this.onNeedGesture(); this.onError('start-failed', ERR_TEXT['start-failed'], false); }
        else setTimeout(() => this._startOne(), 400);
      }
    }

    _watchdog() {
      if (!this.want || this.suspended) return;
      const idle = Date.now() - this.lastEventAt;
      // iOS sometimes silently stops delivering results without firing onend: recycle the session.
      if (this.rec && idle > (IS_IOS ? 7000 : 15000)) {
        const r = this.rec; this.rec = null; this.running = false;
        r.onresult = r.onend = r.onerror = r.onstart = null;
        try { r.abort(); } catch (e) {}
        this.onText(this.session, null, true);
        this._startOne();
      } else if (!this.rec && idle > 4000) {
        // a restart never happened (e.g. iOS refused start without a tap)
        this.lastEventAt = Date.now();
        this._startOne();
        if (!this.rec) this.onNeedGesture();
      }
    }
  }

  /* ---------- Speech output ---------- */
  class Speaker {
    constructor() {
      this.synth = root.speechSynthesis || null;
      this.voices = [];
      this.settings = { voiceURI: '', rate: 1.0, volume: 1.0, engine: 'native', lang: 'uk-UA', azureKey: '', azureRegion: 'westeurope', azureVoice: 'uk-UA-PolinaNeural' };
      this.speaking = false;
      this.audio = null;
      this._loadVoices();
      if (this.synth && 'onvoiceschanged' in this.synth) this.synth.onvoiceschanged = () => this._loadVoices();
      // Safari sometimes fills the list late
      let n = 0; const t = setInterval(() => { this._loadVoices(); if (++n > 10) clearInterval(t); }, 500);
      this.onVoices = () => {};
    }
    _loadVoices() {
      if (!this.synth) return;
      const v = this.synth.getVoices() || [];
      if (v.length !== this.voices.length) { this.voices = v; this.onVoices && this.onVoices(v); }
    }
    ukrainianVoices() { return this.voices.filter(v => /^uk([-_]|$)/i.test(v.lang)); }
    pickVoice() {
      const byURI = this.voices.find(v => v.voiceURI === this.settings.voiceURI);
      if (byURI) return byURI;
      const uk = this.ukrainianVoices();
      return uk.find(v => /premium|enhanced|покращ/i.test(v.name)) || uk[0] || null;
    }
    // Must be called inside a user tap on iOS so later speech is allowed.
    unlock() {
      if (this.synth) {
        try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; this.synth.speak(u); } catch (e) {}
      }
      if (!this.audio) { this.audio = new Audio(); this.audio.playsInline = true; }
      try {
        this.audio.src = 'data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAACAAABhgC7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7//////////////////////////////////////////////////////////////////8AAAAATGF2YzU4LjEzAAAAAAAAAAAAAAAAJAAAAAAAAAAAAYYoRBqpAAAAAAD/+xBkAA/wAABpAAAACAAADSAAAAEAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
        const p = this.audio.play(); if (p && p.catch) p.catch(() => {});
      } catch (e) {}
    }
    cancel() {
      if (this.synth) try { this.synth.cancel(); } catch (e) {}
      if (this.audio) try { this.audio.pause(); } catch (e) {}
      this.speaking = false;
    }
    /* ---- Microsoft Azure neural voices (uk-UA-PolinaNeural / uk-UA-OstapNeural).
     * Called directly from the phone (Azure allows CORS). The key is typed by the user
     * and kept only in this browser's localStorage. */
    _azureSSML(text) {
      const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const pct = Math.round((this.settings.rate - 1) * 100);
      return '<speak version="1.0" xml:lang="uk-UA"><voice name="' + this.settings.azureVoice + '">' +
        '<prosody rate="' + (pct >= 0 ? '+' : '') + pct + '%">' + esc + '</prosody></voice></speak>';
    }
    _azureKey(text) { return [this.settings.azureVoice, this.settings.rate, text].join('|'); }
    async _azureFetch(text) {
      this.cache = this.cache || new Map();
      const k = this._azureKey(text);
      if (this.cache.has(k)) return this.cache.get(k);
      const s = this.settings;
      if (!s.azureKey || !s.azureRegion) throw new Error('Не вказано ключ або регіон Azure');
      const region = s.azureRegion.toLowerCase().replace(/[^a-z0-9]/g, ''); // "West Europe" -> "westeurope"
      const p = fetch('https://' + region + '.tts.speech.microsoft.com/cognitiveservices/v1', {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': s.azureKey.trim(),
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3'
        },
        body: this._azureSSML(text)
      }).then(async res => {
        if (!res.ok) {
          const why = res.status === 401 ? 'неправильний ключ або регіон' : res.status === 429 ? 'перевищено ліміт запитів' : 'код ' + res.status;
          throw new Error('Azure: ' + why);
        }
        return URL.createObjectURL(await res.blob());
      });
      this.cache.set(k, p);
      p.catch(() => this.cache.delete(k));
      return p;
    }
    // Download prompts in advance so a hint starts instantly after a pause.
    prefetch(texts) {
      if (this.settings.engine !== 'azure') return;
      texts.forEach(t => { if (t) this._azureFetch(t).catch(() => {}); });
    }
    async _speakAzure(text) {
      const url = await this._azureFetch(text);
      if (!this.audio) { this.audio = new Audio(); this.audio.playsInline = true; }
      const a = this.audio;
      a.src = url; a.volume = this.settings.volume;
      this.speaking = true;
      await new Promise((resolve) => {
        const t = setTimeout(fin, 20000);
        function fin() { clearTimeout(t); a.onended = a.onerror = null; resolve(); }
        a.onended = fin; a.onerror = fin;
        const p = a.play(); if (p && p.catch) p.catch(fin);
      });
      this.speaking = false;
      return { ok: true };
    }

    speak(text) {
      this.cancel();
      this.lastError = null;
      if (!text) return Promise.resolve();
      if (this.settings.engine === 'azure') {
        return this._speakAzure(text).catch(err => {
          this.lastError = err.message;
          console.warn('Azure failed, falling back to native voice', err);
          return this._speakNative(text);
        });
      }
      if (this.settings.engine === 'elevenlabs') {
        return this._speakEleven(text).catch(err => {
          console.warn('ElevenLabs failed, falling back to native voice', err);
          return this._speakNative(text);
        });
      }
      return this._speakNative(text);
    }
    _speakNative(text) {
      return new Promise((resolve) => {
        if (!this.synth) return resolve({ ok: false, reason: 'no-synth' });
        const u = new SpeechSynthesisUtterance(text);
        const v = this.pickVoice();
        if (v) u.voice = v;
        u.lang = v ? v.lang : this.settings.lang;
        u.rate = this.settings.rate;
        u.volume = this.settings.volume;
        this.speaking = true;
        let done = false;
        const finish = (r) => { if (done) return; done = true; this.speaking = false; clearTimeout(t); resolve(r); };
        u.onend = () => finish({ ok: true });
        u.onerror = (e) => finish({ ok: false, reason: e.error });
        // iOS occasionally never fires onend: time-based fallback
        const t = setTimeout(() => finish({ ok: true, timeout: true }), 2500 + text.length * 110 / Math.max(0.5, this.settings.rate));
        this.synth.speak(u);
      });
    }
    async _speakEleven(text) {
      const res = await fetch('api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      if (!res.ok) throw new Error('tts ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (!this.audio) { this.audio = new Audio(); this.audio.playsInline = true; }
      const a = this.audio;
      a.src = url; a.volume = this.settings.volume; a.playbackRate = this.settings.rate;
      this.speaking = true;
      await new Promise((resolve) => {
        const fin = () => { a.onended = a.onerror = null; this.speaking = false; URL.revokeObjectURL(url); resolve(); };
        a.onended = fin; a.onerror = fin;
        const p = a.play(); if (p && p.catch) p.catch(fin);
      });
      return { ok: true };
    }
  }

  root.PrompterSpeech = { Recognizer, Speaker, IS_IOS, IS_STANDALONE, SR_SUPPORTED: !!SR, ERR_TEXT };
})(window);
