/* App controller: UI, storage, session loop. */
(function () {
  'use strict';
  const { analyzeScript, Tracker, promptText, contentStems, stemMatch } = window.PrompterCore;
  const { Recognizer, Speaker, IS_IOS, IS_STANDALONE, SR_SUPPORTED } = window.PrompterSpeech;
  const $ = (id) => document.getElementById(id);
  const DEV = /[?&]dev=1/.test(location.search);       // shows a text box to simulate speech
  const NO_MIC = /[?&]nomic=1/.test(location.search);  // dev: do not start real recognition

  const SENS_MS = { high: 1000, medium: 1600, low: 2400 };
  const STUCK_MS = 2500;          // extra silence while a topic looks unfinished (e.g. you stumbled)
  const AUTO_DETAIL_MS = 9000;    // short mode: if silent this long after a hint, give the detailed one

  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ap.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ap.' + k, JSON.stringify(v)); } catch (e) {} }
  };
  const settings = Object.assign({ lang: 'uk-UA', voiceURI: '', rate: 1.0, volume: 1, sens: 'medium', wait: 1, detail: 'short', engine: 'native', azureKey: '', azureRegion: 'westeurope', azureVoice: 'uk-UA-PolinaNeural' }, store.get('settings', {}));
  let scripts = store.get('scripts', []);
  let current = null; // {id, title, text, analysis}

  /* ---------- speech output ---------- */
  const speaker = new Speaker();
  const applySpeakerSettings = () => {
    Object.assign(speaker.settings, { voiceURI: settings.voiceURI, rate: settings.rate, volume: settings.volume, engine: settings.engine, lang: settings.lang,
      azureKey: settings.azureKey, azureRegion: settings.azureRegion, azureVoice: settings.azureVoice });
    const box = document.getElementById('azureBox');
    if (box) box.classList.toggle('hidden', settings.engine !== 'azure');
  };
  applySpeakerSettings();

  /* ---------- environment checks ---------- */
  function envCheck() {
    const w = [];
    if (!SR_SUPPORTED) w.push('Цей браузер не підтримує розпізнавання мовлення. На iPhone відкрийте сторінку в Safari.');
    if (IS_IOS && IS_STANDALONE) w.push('Ви відкрили суфлер з ярлика на головному екрані. У такому режимі iOS вимикає розпізнавання мовлення — відкрийте цю адресу у звичайній вкладці Safari.');
    if (!window.isSecureContext) w.push('Сторінка відкрита не через HTTPS — мікрофон буде заблоковано. Відкрийте її за https:// адресою.');
    $('envWarning').innerHTML = w.join('<br><br>');
    $('envWarning').classList.toggle('hidden', !w.length);
    setStat('stRec', SR_SUPPORTED ? 'підтримується (uk-UA перевірте кнопкою)' : 'не підтримується', SR_SUPPORTED ? 'mid' : 'bad');
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'microphone' }).then(p => {
        const upd = () => setStat('stMic', { granted: 'дозволено', denied: 'заборонено', prompt: 'запитає дозвіл' }[p.state] || p.state, p.state === 'granted' ? 'ok' : p.state === 'denied' ? 'bad' : 'mid');
        upd(); p.onchange = upd;
      }).catch(() => {});
    }
    fetch('api/config').then(r => r.ok ? r.json() : null).then(cfg => {
      const opt = $('sEngine').querySelector('[value=elevenlabs]');
      if (cfg && cfg.elevenlabs) { opt.disabled = false; opt.textContent = 'ElevenLabs (платно, через ваш сервер)'; $('elevenNote').textContent = 'Сервер має ключ ElevenLabs. Використовується лише якщо ви оберете його тут; кожна підказка коштує символів вашого тарифу.'; }
      else if (settings.engine === 'elevenlabs') { settings.engine = 'native'; saveSettings(); }
    }).catch(() => {});
  }
  function setStat(id, text, cls) { const el = $(id); el.textContent = text; el.className = cls || ''; }

  function renderVoices() {
    const all = speaker.voices;
    const uk = speaker.ukrainianVoices();
    const sel = $('sVoice');
    sel.innerHTML = '';
    const add = (v) => { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = v.name + ' (' + v.lang + ')'; sel.appendChild(o); };
    const auto = document.createElement('option'); auto.value = ''; auto.textContent = 'Автоматично (український)'; sel.appendChild(auto);
    uk.forEach(add);
    const others = all.filter(v => !uk.includes(v));
    if (others.length) { const g = document.createElement('optgroup'); g.label = 'Інші мови (не рекомендовано)'; others.forEach(v => { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = v.name + ' (' + v.lang + ')'; g.appendChild(o); }); sel.appendChild(g); }
    sel.value = settings.voiceURI;
    if (!window.speechSynthesis) setStat('stVoice', 'синтез мовлення недоступний', 'bad');
    else if (uk.length) setStat('stVoice', uk.map(v => v.name).join(', '), 'ok');
    else if (all.length) setStat('stVoice', 'українського голосу немає — див. «Перевірити голос»', 'bad');
    else setStat('stVoice', 'завантаження голосів…', 'mid');
  }
  speaker.onVoices = renderVoices;

  /* ---------- settings UI ---------- */
  function saveSettings() { store.set('settings', settings); applySpeakerSettings(); }
  function bindSettings() {
    const bind = (id, key, out, fmt, num) => {
      const el = $(id); el.value = settings[key];
      const show = () => { if (out) $(out).textContent = fmt(settings[key]); };
      show();
      el.addEventListener('input', () => { settings[key] = num ? parseFloat(el.value) : el.value; show(); saveSettings(); });
    };
    bind('sLang', 'lang');
    bind('sVoice', 'voiceURI');
    bind('sRate', 'rate', 'oRate', v => v.toFixed(2) + '×', true);
    bind('sVol', 'volume', 'oVol', v => Math.round(v * 100) + '%', true);
    bind('sSens', 'sens');
    bind('sWait', 'wait', 'oWait', v => v + ' с', true);
    bind('sDetail', 'detail');
    bind('sEngine', 'engine');
    bind('sAzVoice', 'azureVoice');
    bind('sAzKey', 'azureKey');
    bind('sAzRegion', 'azureRegion');
    applySpeakerSettings();
  }

  async function testAzure() {
    speaker.unlock();
    const out = $('azureOut');
    if (!settings.azureKey || !settings.azureRegion) { out.textContent = 'Вставте ключ і регіон з порталу Azure.'; out.className = 'hint bad'; return; }
    out.textContent = 'Звертаюся до Azure…'; out.className = 'hint';
    try {
      const t0 = Date.now();
      await speaker._azureFetch('Далі: розкажіть, чому регулярне харчування важливе для літніх людей.');
      out.textContent = 'Працює ✓ (відповідь за ' + ((Date.now() - t0) / 1000).toFixed(1) + ' с). Слухайте в навушниках.'; out.className = 'hint ok';
      speaker.speak('Далі: розкажіть, чому регулярне харчування важливе для літніх людей.');
    } catch (e) {
      out.textContent = e.message + '. Перевірте KEY 1 і регіон (наприклад westeurope) у розділі «Keys and Endpoint».'; out.className = 'hint bad';
    }
  }

  /* ---------- scripts ---------- */
  function renderSaved() {
    const sel = $('savedScripts');
    sel.innerHTML = '<option value="">Мої сценарії…</option>';
    scripts.slice().sort((a, b) => b.updatedAt - a.updatedAt).forEach(s => {
      const o = document.createElement('option'); o.value = s.id; o.textContent = s.title; sel.appendChild(o);
    });
    if (current) sel.value = current.id;
  }
  function persistCurrent() {
    if (!current) return;
    current.updatedAt = Date.now();
    const i = scripts.findIndex(s => s.id === current.id);
    if (i >= 0) scripts[i] = current; else scripts.push(current);
    store.set('scripts', scripts); store.set('currentId', current.id);
    renderSaved();
  }
  function loadScript(s) {
    current = s;
    $('title').value = s.title; $('script').value = s.text;
    renderSections();
    store.set('currentId', s.id); renderSaved();
  }
  function analyze() {
    const text = $('script').value.trim();
    if (!text) { alert('Спочатку вставте текст сценарію.'); return; }
    const analysis = analyzeScript(text, $('title').value);
    // same script if the text or the title is unchanged; otherwise save as a new one
    const id = current && (current.text === text || current.title === $('title').value.trim()) ? current.id : 's' + Date.now();
    current = { id, title: analysis.title, text, analysis, updatedAt: Date.now() };
    $('title').value = analysis.title;
    persistCurrent();
    renderSections();
  }
  function renderSections() {
    const box = $('sectionsBox'), list = $('sectionsList');
    if (!current || !current.analysis) { box.classList.add('hidden'); $('startBtn').disabled = true; return; }
    const secs = current.analysis.sections;
    list.innerHTML = '';
    const roleName = { intro: 'вступ', main: 'основне', outro: 'висновок' };
    secs.forEach((s, i) => {
      const li = document.createElement('li');
      li.innerHTML = '<div class="meta"><b>' + (i + 1) + '</b><span class="role">' + roleName[s.role] + '</span><span>' + esc(s.heading || '') + '</span></div>';
      const inp = document.createElement('textarea'); inp.rows = 2; inp.value = s.prompt; inp.setAttribute('aria-label', 'Підказка ' + (i + 1));
      inp.addEventListener('change', () => { s.prompt = inp.value.trim() || s.prompt; persistCurrent(); });
      li.appendChild(inp);
      const src = document.createElement('div'); src.className = 'src'; src.textContent = s.text; li.appendChild(src);
      list.appendChild(li);
    });
    $('sectionsCount').textContent = '· ' + secs.length;
    box.classList.remove('hidden');
    $('startBtn').disabled = !secs.length;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- tests on setup screen ---------- */
  function testVoice() {
    speaker.unlock();
    const uk = speaker.ukrainianVoices();
    const v = speaker.pickVoice();
    let msg = 'Голосів у системі: ' + speaker.voices.length + '. Українських: ' + uk.length + (uk.length ? ' (' + uk.map(x => x.name + (x.localService ? ', на пристрої' : '')).join('; ') + ')' : '') + '.\n';
    if (!uk.length) msg += 'Українського голосу не знайдено. iPhone: Параметри → Доступність → Вміст мовлення → Голоси → Українська → завантажте «Леся». Потім перезавантажте сторінку.\n';
    msg += 'Звучить: ' + (v ? v.name : 'системний голос за замовчуванням');
    $('testOut').textContent = msg;
    speaker.speak('Далі: розкажіть, чому регулярне харчування важливе для літніх людей.');
  }

  let micTest = null;
  function testMic() {
    if (micTest) return;
    speaker.unlock();
    if (!SR_SUPPORTED) { $('testOut').textContent = 'Розпізнавання мовлення недоступне в цьому браузері.'; return; }
    $('testOut').textContent = 'Скажіть щось українською… (8 секунд)';
    let heard = '', err = null;
    const committed = [];
    micTest = new Recognizer({
      lang: settings.lang,
      onText: (id, t, fin) => { if (t) heard = t; if (fin && heard) { committed.push(heard); heard = ''; } if (!err) $('testOut').textContent = 'Почуто: ' + committed.concat(heard ? [heard] : []).join(' '); },
      onState: (s) => { if (s === 'listening') setStat('stMic', 'дозволено, слухаю', 'ok'); },
      onError: (code, text) => {
        err = code; $('testOut').textContent = 'Помилка: ' + code + '\n' + text;
        if (code === 'not-allowed' || code === 'audio-capture') setStat('stMic', 'заборонено / недоступний', 'bad');
        if (code === 'language-not-supported' || code === 'service-not-allowed') setStat('stRec', 'українська недоступна', 'bad');
      }
    });
    micTest.start();
    setTimeout(() => {
      micTest.stop(); micTest = null;
      const all = committed.concat(heard ? [heard] : []).join(' ').trim();
      if (all) {
        const cyr = /[іїєґ]/i.test(all) ? 'Розпізнано українською ✓' : /[а-я]/i.test(all) ? 'Розпізнано кирилицею (перевірте, що це українська)' : 'Увага: текст не кирилицею — українська, можливо, не підтримується';
        $('testOut').textContent = 'Почуто: ' + all + '\n' + cyr;
        setStat('stRec', /[а-яіїєґ]/i.test(all) ? 'працює (uk-UA)' : 'працює, але не українською', /[а-яіїєґ]/i.test(all) ? 'ok' : 'bad');
      } else if (!/Помилка/.test($('testOut').textContent)) {
        $('testOut').textContent = 'Нічого не почуто. Перевірте мікрофон/AirPods і дозвіл Safari на мікрофон.';
      }
    }, 8000);
  }

  /* ---------- live session ---------- */
  const S = {
    running: false, paused: false, tracker: null, secs: [],
    committed: '', sessions: {}, ignored: new Set(),
    lastSpeechAt: 0, ignoreUntil: 0, speaking: false,
    history: [], waitingAfterPrompt: false, tokensAtPrompt: 0, detailGiven: false, finishedSaid: false,
    lastPromptAt: 0, loop: null, wake: null, startedAt: 0
  };
  let recognizer = null;

  function log(...a) { if (!DEV) return; const p = $('devLog'); p.textContent = new Date().toLocaleTimeString() + ' ' + a.join(' ') + '\n' + p.textContent; }

  function fullTranscript() {
    return (S.committed + ' ' + Object.keys(S.sessions).filter(k => !S.ignored.has(+k)).map(k => S.sessions[k]).join(' ')).trim();
  }

  function isEcho(text) {
    const last = S.history[S.history.length - 1];
    if (!last) return false;
    const a = contentStems(text), b = contentStems(last.text);
    if (a.length < 2) return false;
    const hit = a.filter(t => b.some(x => stemMatch(t, x))).length;
    return hit / a.length >= 0.7;
  }

  function onText(id, text, final, meaningful) {
    if (!S.running) return;
    if (text != null) {
      if (Date.now() < S.ignoreUntil || S.speaking) { S.ignored.add(id); return; }
      if (S.history.length && Date.now() - S.lastPromptAt < 6000 && isEcho(text)) { S.ignored.add(id); log('ignored echo:', text); return; }
      S.sessions[id] = text;
      // repeated transcripts and "е-е" do not reset the pause timer
      if (meaningful !== false) S.lastSpeechAt = Date.now();
    }
    if (final) {
      if (S.sessions[id] && !S.ignored.has(id)) S.committed += ' ' + S.sessions[id];
      delete S.sessions[id]; S.ignored.delete(id);
    }
    const full = fullTranscript();
    S.tracker.update(full);
    if (S.waitingAfterPrompt && S.tracker.tokens.length - S.tokensAtPrompt >= 2) S.waitingAfterPrompt = false;
    $('heard').textContent = full.split(/\s+/).slice(-16).join(' ');
    render();
  }

  function currentIndex() {
    const t = S.tracker;
    if (t.active >= 0 && !t.done[t.active]) return t.active;
    if (t.expected >= 0 && !t.done[t.expected]) return t.expected;
    const f = t.firstUndone(0);
    return f >= 0 ? f : S.secs.length - 1;
  }

  function render() {
    if (!S.tracker) return;
    const t = S.tracker, i = currentIndex(), n = S.secs.length;
    $('curNum').textContent = i + 1; $('curTotal').textContent = n;
    const sec = S.secs[i];
    $('curTopic').textContent = sec ? cap(sec.topic) : '—';
    const nxt = t.nextUndoneAfter(i);
    $('nextTopic').textContent = (nxt >= 0 && nxt !== i) ? 'Далі: ' + S.secs[nxt].topic : (t.firstUndone(0) < 0 ? 'Усі пункти розкрито' : '');
    const bar = $('progress');
    if (bar.children.length !== n) { bar.innerHTML = ''; for (let k = 0; k < n; k++) bar.appendChild(document.createElement('i')); }
    [...bar.children].forEach((el, k) => { el.className = t.done[k] ? 'done' : (k === i ? 'cur' : ''); });
  }
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  function setState(text, cls) { const c = $('recState'); c.textContent = text; c.className = 'chip ' + (cls || ''); }

  async function say(text, meta) {
    if (!text) return;
    S.speaking = true; S.lastPromptAt = Date.now();
    setState('Підказка', 'speaking');
    $('lastPrompt').textContent = '🎧 ' + text;
    log('SAY:', text);
    if (recognizer) recognizer.suspend();
    // iOS needs a moment to switch the audio session from recording to playback and back;
    // without it the prompt can be silent and the mic restart fails.
    if (IS_IOS && recognizer) await wait(300);
    try { await speaker.speak(ttsText(text)); } catch (e) { console.warn(e); }
    if (IS_IOS && recognizer) await wait(450);
    S.speaking = false;
    S.ignoreUntil = Date.now() + 400;
    S.lastSpeechAt = Date.now();
    if (S.running && !S.paused) {
      setState('Слухаю');
      if (recognizer) recognizer.resume();
    }
  }
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  // smoother speech: no exclamation/question intonation in the middle, no ellipsis
  const ttsText = (t) => t.replace(/[!?]+(?=\s+\S)/g, ',').replace(/…/g, '').replace(/\s*—\s*/g, ', ').replace(/\s+/g, ' ').trim();

  function deliver(d, forceDetail) {
    const detailed = forceDetail || settings.detail === 'detailed';
    let text;
    if (d.kind === 'finished') text = 'Усі пункти розкрито. Можна завершувати.';
    else text = promptText(S.secs[d.index], d.kind, detailed);
    if (d.index >= 0) S.tracker.expect(d.index);
    S.history.push({ kind: d.kind, index: d.index, text });
    S.waitingAfterPrompt = true;
    S.tokensAtPrompt = S.tracker.tokens.length;
    S.detailGiven = detailed;
    render();
    say(text);
  }

  function renderDiag(silence) {
    const v = speaker.pickVoice();
    const mic = !recognizer ? (NO_MIC ? 'тест' : 'вимкнено') : recognizer.running ? 'слухає' : recognizer.suspended ? 'пауза' : recognizer.want ? 'перезапуск…' : 'зупинено';
    $('diag').textContent = '🎙 ' + mic + (recognizer && recognizer.lastError ? ' (' + recognizer.lastError + ')' : '') +
      ' · тиша ' + (silence / 1000).toFixed(1) + ' с · голос: ' +
      (settings.engine === 'azure' ? 'Azure ' + (settings.azureVoice.includes('Ostap') ? 'Остап' : 'Поліна') + (speaker.lastError ? ' ✗ ' + speaker.lastError + ' → iPhone' : '')
        : (v ? v.name : 'не український!'));
  }

  function tick() {
    if (!S.running) return;
    const now = Date.now();
    const silence = now - S.lastSpeechAt;
    renderDiag(S.speaking ? 0 : silence);
    if (S.paused || S.speaking) return;
    const pauseMs = SENS_MS[settings.sens] + settings.wait * 1000;
    if (S.waitingAfterPrompt) {
      // nothing said since the last hint
      const last = S.history[S.history.length - 1];
      if (!S.detailGiven && last && last.index >= 0 && last.kind !== 'finished' && silence > pauseMs + AUTO_DETAIL_MS) {
        S.detailGiven = true;
        const sec = S.secs[last.index];
        const text = 'Детальніше: ' + sec.detail;
        S.history.push({ kind: 'detail', index: last.index, text });
        say(text);
      }
      return;
    }
    const d = S.tracker.decide(silence, pauseMs, STUCK_MS);
    if (!d) return;
    if (d.kind === 'finished') {
      if (S.finishedSaid) return;
      S.finishedSaid = true;
    }
    log('decide', d.kind, d.index + 1, 'silence', silence);
    deliver(d);
  }

  async function requestWakeLock() {
    try { if ('wakeLock' in navigator) { S.wake = await navigator.wakeLock.request('screen'); } } catch (e) { log('wakelock', e.message); }
  }

  function startSession() {
    if (!current || !current.analysis) return;
    speaker.unlock(); // inside the tap: allows later speech on iOS
    S.secs = current.analysis.sections;
    S.tracker = new Tracker(current.analysis);
    Object.assign(S, { running: true, paused: false, committed: '', sessions: {}, ignored: new Set(), history: [], waitingAfterPrompt: false, tokensAtPrompt: 0, detailGiven: false, finishedSaid: false, lastSpeechAt: Date.now(), ignoreUntil: 0, speaking: false, startedAt: Date.now() });
    $('setup').classList.add('hidden'); $('summary').classList.add('hidden'); $('rec').classList.remove('hidden');
    $('heard').textContent = ''; $('lastPrompt').textContent = ''; $('recError').classList.add('hidden');
    // Azure: download all point prompts now, so hints play instantly
    const detailed = settings.detail === 'detailed';
    speaker.prefetch(S.secs.map(s => ttsText(promptText(s, 'next', detailed))).concat([ttsText('Усі пункти розкрито. Можна завершувати.')]));
    if (settings.engine === 'native' && speaker.voices.length && !speaker.ukrainianVoices().length) {
      $('recError').textContent = 'На телефоні немає українського голосу — підказки читатиме іншомовний голос з акцентом. Завантажте «Леся»: Параметри → Доступність → Вміст мовлення → Голоси → Українська.';
      $('recError').classList.remove('hidden');
    }
    $('pauseBtn').textContent = 'Пауза';
    $('devBox').classList.toggle('hidden', !DEV);
    setState('Слухаю');
    render();
    requestWakeLock();

    if (!NO_MIC) {
      recognizer = new Recognizer({
        lang: settings.lang,
        onText,
        onActivity: () => {},
        onState: (s) => { if (s === 'listening' && !S.speaking && !S.paused) setState('Слухаю'); },
        onError: (code, text, fatal) => {
          log('rec error', code);
          $('recError').textContent = text; $('recError').classList.remove('hidden');
          if (fatal) { setState('Помилка', 'err'); showTapResume(text); }
          setTimeout(() => { if (!fatal) $('recError').classList.add('hidden'); }, 6000);
        },
        onNeedGesture: () => showTapResume('iOS зупинив мікрофон. Торкніться, щоб продовжити.')
      });
      recognizer.start();
    }
    clearInterval(S.loop); S.loop = setInterval(tick, 200);
  }

  function pauseSession() {
    if (!S.running) return;
    S.paused = !S.paused;
    if (S.paused) { speaker.cancel(); S.speaking = false; if (recognizer) recognizer.suspend(); setState('Пауза', 'paused'); $('pauseBtn').textContent = 'Продовжити'; }
    else { S.lastSpeechAt = Date.now(); if (recognizer) recognizer.resume(); setState('Слухаю'); $('pauseBtn').textContent = 'Пауза'; }
  }

  function stopSession(showSummary) {
    S.running = false; clearInterval(S.loop);
    speaker.cancel();
    if (recognizer) { recognizer.stop(); recognizer = null; }
    try { S.wake && S.wake.release(); } catch (e) {} S.wake = null;
    $('rec').classList.add('hidden');
    if (showSummary && S.tracker) {
      const t = S.tracker;
      const covered = t.done.filter(Boolean).length;
      $('sumText').textContent = 'Розкрито ' + covered + ' з ' + S.secs.length + ' пунктів за ' + Math.round((Date.now() - S.startedAt) / 60000) + ' хв.';
      $('sumList').innerHTML = S.secs.map((s, i) => '<li class="' + (t.done[i] ? '' : 'miss') + '">' + (t.done[i] ? '✓ ' : '✗ ') + esc(cap(s.topic)) + '</li>').join('');
      $('summary').classList.remove('hidden');
    } else $('setup').classList.remove('hidden');
  }

  function showTapResume(reason) {
    if (!S.running || S.paused) return;
    $('tapReason').textContent = reason || '';
    $('tapResume').classList.remove('hidden');
  }

  /* ---------- buttons ---------- */
  function onRepeat() {
    speaker.unlock();
    const last = S.history[S.history.length - 1];
    if (last) say(last.text);
    else deliver({ kind: 'next', index: currentIndex() });
  }
  function onPrev() {
    speaker.unlock();
    const h = S.history;
    if (h.length >= 2) say(h[h.length - 2].text); else if (h.length) say(h[0].text);
  }
  function onSkip() {
    speaker.unlock();
    const i = currentIndex();
    S.tracker.markDone(i);
    const d = S.tracker.decide(Infinity, 0, 0) || { kind: 'finished', index: -1 };
    if (d.kind === 'finished') S.finishedSaid = true;
    deliver(d);
  }

  /* ---------- wiring ---------- */
  function init() {
    bindSettings();
    renderVoices();
    envCheck();
    renderSaved();
    const cid = store.get('currentId', null);
    const s = scripts.find(x => x.id === cid);
    if (s) loadScript(s);

    $('analyzeBtn').onclick = analyze;
    $('file').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = () => { $('script').value = r.result; if (!$('title').value) $('title').value = f.name.replace(/\.[^.]+$/, ''); current = null; analyze(); };
      r.readAsText(f, 'utf-8');
    };
    $('script').addEventListener('input', () => { $('startBtn').disabled = !(current && current.text === $('script').value.trim()); });
    $('savedScripts').onchange = (e) => { const s2 = scripts.find(x => x.id === e.target.value); if (s2) loadScript(s2); };
    $('deleteScript').onclick = () => {
      if (!current || !confirm('Видалити сценарій «' + current.title + '» з цього пристрою?')) return;
      scripts = scripts.filter(x => x.id !== current.id); store.set('scripts', scripts);
      current = null; $('title').value = ''; $('script').value = ''; renderSections(); renderSaved();
    };
    $('testVoice').onclick = testVoice;
    $('testAzure').onclick = testAzure;
    $('testMic').onclick = testMic;
    $('startBtn').onclick = startSession;
    $('pauseBtn').onclick = pauseSession;
    $('stopBtn').onclick = () => stopSession(false);
    $('doneBtn').onclick = () => stopSession(true);
    $('backBtn').onclick = () => { $('summary').classList.add('hidden'); $('setup').classList.remove('hidden'); };
    $('repeatBtn').onclick = onRepeat;
    $('prevBtn').onclick = onPrev;
    $('skipBtn').onclick = onSkip;
    $('tapResume').onclick = () => {
      $('tapResume').classList.add('hidden');
      speaker.unlock();
      if (recognizer) { recognizer.stop(); recognizer.start(); }
      S.lastSpeechAt = Date.now();
      requestWakeLock();
    };

    // dev simulation
    let devId = 100000;
    const devSay = () => {
      const v = $('devInput').value.trim(); if (!v) return;
      const id = ++devId;
      onText(id, v, false); onText(id, null, true);
      $('devInput').value = '';
    };
    $('devSend').onclick = devSay;
    $('devInput').addEventListener('keydown', e => { if (e.key === 'Enter') devSay(); });
    $('devSilence').onclick = () => { S.lastSpeechAt -= 10000; };

    // interruptions: phone call, app switch, screen lock
    document.addEventListener('visibilitychange', () => {
      if (!S.running) return;
      if (document.hidden) { speaker.cancel(); if (recognizer) recognizer.suspend(); }
      else if (!S.paused) {
        requestWakeLock();
        S.lastSpeechAt = Date.now();
        if (recognizer) { recognizer.resume(); setTimeout(() => { if (recognizer && !recognizer.rec) showTapResume('Мікрофон зупинився, коли застосунок був у фоні.'); }, 1500); }
      }
    });

    window.__prompter = { S, settings, speaker, onText, analyze: analyzeScript }; // for debugging/tests
  }
  init();
})();
