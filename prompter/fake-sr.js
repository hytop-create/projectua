/* Test-only fake of iOS Safari speech recognition. Loaded only with ?fakesr=1.
 * Mimics iOS quirks: re-sends the same transcript during silence, turns hesitation into "е",
 * and can fail restarts with 'audio-capture' (as happens right after a prompt plays). */
(function () {
  let current = null;
  window.__fake = { failNext: 0, starts: 0, errors: 0 };
  class FakeSR {
    constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; this.text = ''; }
    start() {
      window.__fake.starts++;
      if (window.__fake.failNext > 0) {
        window.__fake.failNext--; window.__fake.errors++;
        setTimeout(() => { this.onerror && this.onerror({ error: 'audio-capture' }); this.onend && this.onend(); }, 30);
        return;
      }
      current = this;
      setTimeout(() => this.onstart && this.onstart(), 10);
    }
    _emit() {
      const res = [[{ transcript: this.text }]]; res[0].isFinal = false;
      this.onresult && this.onresult({ results: res, resultIndex: 0 });
    }
    stop() { this.abort(); }
    abort() { if (current === this) current = null; setTimeout(() => this.onend && this.onend(), 20); }
  }
  window.webkitSpeechRecognition = FakeSR;
  window.SpeechRecognition = FakeSR;
  window.fakeSay = (t) => { if (!current) return false; current.text = (current.text + ' ' + t).trim(); current._emit(); return true; };
  // iOS behaviour during silence: same transcript again and again
  window.fakeRepeat = (ms) => new Promise(res => {
    const t = setInterval(() => current && current._emit(), 300);
    setTimeout(() => { clearInterval(t); res(); }, ms);
  });
  window.fakeActive = () => !!current;
})();
