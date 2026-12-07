/* Script analysis + position tracking. Pure logic, no browser APIs.
 * Works fully offline: Ukrainian light stemming + weighted keyword coverage. */
(function (root) {
  'use strict';

  const STOP = new Set((
    'і й та а але або бо що щоб як які який яка яке якого якій яких якщо коли де там тут це цей ця ці цього цієї цих цим цією ' +
    'той ті того тієї тих тим я ти він вона воно ми ви вони мене тебе його її нас вас їх мені тобі йому їй нам вам їм ' +
    'мій моя моє мої твій наш наша наше наші ваш ваша ваше ваші свій своя своє свої себе собі ' +
    'в у на з із зі зо до від по за під над про для без через при між перед після о об біля серед ' +
    'не ні ну так же ж би б чи то ось вже ще теж також тому отже адже лише тільки навіть дуже більш більше менш менше ' +
    'може можна треба потрібно є був була було були буде будуть бути має мають весь вся все всі всього кожен кожна кожне ' +
    'інший інша інше інші такий така таке такі сам сама саме самі хто чому ніж аніж тобто наприклад взагалі власне зокрема тощо ' +
    'давайте давай зараз тепер сьогодні просто перш насамперед по-перше по-друге по-третє крім того цьому цим чого чим нього неї них ' +
    'дуже вельми хочу хочемо хотів хотіла скажу скажемо говоримо поговоримо розповім розповісти розкажу важливо також ' +
    'хтось когось комусь кимось щось чогось чимось десь колись якось яку якою якому якої якими звати звуть мене мені ' +
    'наших нашим нашими вашим ваших своїх свого своєму свою нашу вашу цьому цієї тієї того цю ту дуже дуже'
  ).split(/\s+/));

  // Longest first. Removed once from the end if a stem of >= 3 letters remains.
  const ENDINGS = [
    'уванням', 'юванням', 'уванні', 'юванні', 'уванню', 'юванню', 'ування', 'ювання',
    'анням', 'енням', 'інням', 'ання', 'ення', 'іння', 'анні', 'енні', 'анню', 'енню',
    'остями', 'остей', 'ості', 'ість', 'істю',
    'ами', 'ями', 'ові', 'еві', 'ого', 'ому', 'ими', 'іми', 'ого', 'ій', 'ий', 'ої', 'их', 'іх', 'ім', 'ою', 'ею', 'єю',
    'ям', 'ам', 'ах', 'ях', 'ів', 'їв', 'ей', 'ти', 'ть', 'ла', 'ло', 'ли', 'на', 'не', 'ні', 'ну', 'ня', 'ню',
    'а', 'я', 'о', 'е', 'у', 'ю', 'і', 'и', 'ь', 'ї', 'є'
  ];

  function norm(s) {
    return String(s || '').toLowerCase().replace(/[’'ʼ`]/g, '').replace(/ё/g, 'е');
  }
  function words(s) {
    return norm(s).match(/[a-zа-яіїєґ0-9]+(?:-[a-zа-яіїєґ]+)*/g) || [];
  }
  function stem(w) {
    if (/^\d/.test(w)) return w;
    if (w.endsWith('ся') || w.endsWith('сь')) w = w.slice(0, -2);
    for (const e of ENDINGS) {
      if (w.length - e.length >= 3 && w.endsWith(e)) { w = w.slice(0, -e.length); break; }
    }
    return w.slice(0, 6);
  }
  function contentStems(s) {
    const out = [];
    for (const w of words(s)) {
      if (STOP.has(w) || /^0+$/.test(w)) continue;
      if (w.length < 3 && !/^\d/.test(w)) continue;
      out.push(stem(w));
    }
    return out;
  }
  // Prefix-tolerant stem equality ("харч" ~ "харчу").
  function stemMatch(a, b) {
    if (a === b) return true;
    const n = Math.min(a.length, b.length);
    if (n < 4) return false;
    return a.slice(0, n) === b.slice(0, n);
  }

  function splitSentences(text) {
    return (String(text).replace(/\s+/g, ' ').match(/[^.!?…]+[.!?…]*["»)]?/g) || [])
      .map(s => s.trim()).filter(Boolean);
  }
  function wordCount(s) { return (String(s).match(/\S+/g) || []).length; }

  const MARKER = /^\s*(#{1,6}\s+|\d{1,2}[.)]\s+|[IVX]{1,4}[.)]\s+|[-–—•*]\s+)/;

  function isHeadingLine(line) {
    const t = line.trim();
    if (!t) return false;
    if (/^#{1,6}\s+/.test(t)) return true;
    const body = t.replace(MARKER, '');
    const wc = wordCount(body);
    if (MARKER.test(t)) return wc <= 14;
    return wc <= 8 && !/[.!?…,;]$/.test(t) && wc >= 1;
  }

  /* ---------- Script analysis ---------- */
  function analyzeScript(rawText, givenTitle) {
    const text = String(rawText || '').replace(/\r/g, '').trim();
    const lines = text.split('\n');
    let title = (givenTitle || '').trim();

    // Optional title: first line, short, followed by a blank line, when no title given.
    if (!title && lines.length > 2 && isHeadingLine(lines[0]) && !MARKER.test(lines[0]) && !lines[1].trim()) {
      title = lines.shift().trim();
    }

    // 1) raw sections: heading lines start a section, blank lines separate paragraphs.
    const raw = [];
    let cur = null;
    let para = [];
    const flushPara = () => {
      if (!para.length) return;
      const p = para.join(' ').trim();
      para = [];
      if (!p) return;
      if (!cur || (cur.body.length && !cur.heading) || (cur.body.length && cur.closedPara)) {
        cur = { heading: null, body: [] };
        raw.push(cur);
      }
      cur.body.push(p);
      cur.closedPara = true;
    };
    for (const line of lines) {
      if (!line.trim()) { flushPara(); continue; }
      if (isHeadingLine(line)) {
        flushPara();
        cur = { heading: line.trim().replace(MARKER, '').replace(/[:：.]+$/, '').trim(), body: [], closedPara: false };
        raw.push(cur);
        continue;
      }
      // A long numbered/bulleted line is its own section with body text.
      if (MARKER.test(line)) {
        flushPara();
        cur = { heading: null, body: [line.trim().replace(MARKER, '')], closedPara: true };
        raw.push(cur);
        continue;
      }
      para.push(line.trim());
    }
    flushPara();

    // 2) split long sections into chunks of sentences (~35-70 words)
    let chunks = [];
    for (const s of raw) {
      const bodyText = s.body.join(' ');
      const sents = splitSentences(bodyText);
      const total = wordCount(bodyText);
      if (total <= 90) { chunks.push({ heading: s.heading, text: bodyText, sentences: sents }); continue; }
      const parts = Math.ceil(total / 60);
      const target = total / parts;
      let acc = [], n = 0, first = true;
      for (const se of sents) {
        acc.push(se); n += wordCount(se);
        if (n >= target * 0.85) {
          chunks.push({ heading: first ? s.heading : null, parentHeading: s.heading, text: acc.join(' '), sentences: acc });
          acc = []; n = 0; first = false;
        }
      }
      if (acc.length) {
        const last = chunks[chunks.length - 1];
        if (n < 15 && last && !first) { last.sentences = last.sentences.concat(acc); last.text = last.sentences.join(' '); }
        else chunks.push({ heading: first ? s.heading : null, parentHeading: s.heading, text: acc.join(' '), sentences: acc });
      }
    }

    // 3) merge tiny heading-less chunks into the next one
    const merged = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (!c.heading && wordCount(c.text) < 8 && i + 1 < chunks.length) {
        const nx = chunks[i + 1];
        nx.text = (c.text + ' ' + nx.text).trim();
        nx.sentences = c.sentences.concat(nx.sentences);
        continue;
      }
      if (!c.text && !c.heading) continue;
      merged.push(c);
    }
    chunks = merged;

    // 4) keywords (TF-IDF over sections)
    const N = chunks.length;
    const df = new Map();
    const perSection = chunks.map(c => {
      const all = (c.heading ? c.heading + '. ' : '') + c.text;
      const tf = new Map(), forms = new Map();
      const ws = words(all);
      const original = all.match(/[A-Za-zА-ЯІЇЄҐа-яіїєґ’'ʼ0-9]+/g) || [];
      for (let k = 0; k < ws.length; k++) {
        const w = ws[k];
        if (STOP.has(w) || /^0+$/.test(w) || (w.length < 3 && !/^\d/.test(w))) continue;
        const st = stem(w);
        tf.set(st, (tf.get(st) || 0) + 1);
        if (!forms.has(st)) forms.set(st, original[k] || w);
      }
      for (const st of tf.keys()) df.set(st, (df.get(st) || 0) + 1);
      const headStems = new Set(contentStems(c.heading || ''));
      return { tf, forms, headStems };
    });

    const sections = chunks.map((c, i) => {
      const { tf, forms, headStems } = perSection[i];
      const kws = [];
      for (const [st, f] of tf) {
        let w = (1 + Math.log(f)) * Math.log(1 + N / df.get(st));
        if (N === 1) w = 1 + Math.log(f);
        if (headStems.has(st)) w *= 2;
        if (/^\d/.test(st)) w *= 1.5;
        const form = forms.get(st);
        if (form && /^[A-ZА-ЯІЇЄҐ]/.test(form)) w *= 1.3;
        kws.push({ stem: st, w, word: form });
      }
      kws.sort((a, b) => b.w - a.w);
      const keywords = kws.slice(0, 15);
      const numbers = (c.text.match(/\d+(?:[.,]\d+)?\s*%?/g) || []).map(s => s.trim());
      const names = [];
      c.sentences.forEach(se => {
        const ws2 = se.match(/[A-Za-zА-ЯІЇЄҐа-яіїєґ’'ʼ]+/g) || [];
        ws2.slice(1).forEach(w => { if (/^[A-ZА-ЯІЇЄҐ][a-zа-яіїєґ’'ʼ]/.test(w) && !names.includes(w)) names.push(w); });
      });
      return {
        id: i,
        heading: c.heading || null,
        parentHeading: c.parentHeading || null,
        text: c.text,
        sentences: c.sentences,
        keywords,
        numbers,
        names: names.slice(0, 4),
        role: 'main'
      };
    });

    // roles
    sections.forEach((s, i) => {
      const h = norm(s.heading || '');
      if (/вступ|привіт|знайомств/.test(h)) s.role = 'intro';
      else if (/висновок|підсум|заверш|насамкінець/.test(h)) s.role = 'outro';
      else if (sections.length >= 3 && i === 0) s.role = 'intro';
      else if (sections.length >= 3 && i === sections.length - 1) s.role = 'outro';
    });

    sections.forEach(s => {
      s.topic = topicPhrase(s);
      s.prompt = shortPrompt(s);
      s.detail = detailPrompt(s);
    });

    if (!title) title = sections[0] ? (sections[0].heading || cap(sections[0].topic)) : 'Без назви';
    return { title, sections, createdAt: Date.now() };
  }

  const LEAD = /^(отже|отож|також|крім того|окрім того|по-перше|по-друге|по-третє|насамперед|перш за все|по-четверте|і насамкінець|насамкінець|наостанок|далі|тепер|зараз|а ще|ще|до речі|загалом|звісно|справа в тому, що|варто сказати, що|важливо, що|важливо|хочу сказати, що|хочу розповісти|давайте поговоримо про|поговоримо про|розповім про|сьогодні ми поговоримо про|сьогодні поговоримо про|сьогодні|про те, як|про те, що|те, як|те, що)[,:\s—-]+/i;

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function lowerFirst(s) {
    if (!s) return s;
    if (/^[A-ZА-ЯІЇЄҐ]{2}/.test(s)) return s; // acronym
    return s.charAt(0).toLowerCase() + s.slice(1);
  }
  function trimWords(s, n) {
    const ws = s.split(/\s+/);
    return ws.length <= n ? s : ws.slice(0, n).join(' ') + '…';
  }
  function cleanSentence(s) {
    let t = s.trim().replace(/[.!?…]+["»)]?$/, '');
    for (let k = 0; k < 2; k++) t = t.replace(LEAD, '');
    return t.trim();
  }

  function topicPhrase(s) {
    if (s.heading) return trimWords(s.heading, 10);
    let best = s.sentences[0] || s.text;
    if (wordCount(best) < 5 && s.sentences[1]) best = s.sentences[0] + ' ' + s.sentences[1];
    let t = cleanSentence(best);
    // keep the first clause if it is meaningful
    const clause = t.split(/\s*[,;:—–]\s+|\s+-\s+/)[0];
    if (wordCount(clause) >= 4) t = clause;
    return trimWords(t, 10);
  }

  function shortPrompt(s) {
    const t = lowerFirst(s.topic);
    if (s.role === 'intro') return 'Почніть зі вступу: ' + t;
    if (s.role === 'outro') return 'Завершіть висновком: ' + t;
    return 'Далі: ' + t;
  }

  function detailPrompt(s) {
    const parts = [];
    let wc = 0;
    for (const se of s.sentences) {
      const c = cleanSentence(se);
      if (!c) continue;
      if (wc && wc + wordCount(c) > 32) break;
      parts.push(trimWords(c, 32)); wc += wordCount(c);
    }
    let out = (s.heading ? s.heading + '. ' : '') + parts.join('. ');
    const told = norm(out);
    const extra = s.numbers.concat(s.names).filter(x => !told.includes(norm(x)));
    if (extra.length) out += '. Не забудьте: ' + extra.slice(0, 4).join(', ');
    return out.replace(/\s+/g, ' ').trim() + '.';
  }

  /* ---------- Live tracker ---------- */
  class Tracker {
    constructor(analysis, opts) {
      this.sections = analysis.sections;
      this.opts = Object.assign({ coverThreshold: 0.3, windowTokens: 24, switchScore: 0.18, minWordsToFinish: 12, unsureExtraMs: 1200 }, opts || {});
      this.reset();
    }
    reset() {
      const n = this.sections.length;
      this.coverage = new Array(n).fill(0);
      this.matched = this.sections.map(() => new Set());
      this.wordsWhileActive = new Array(n).fill(0);
      this.done = new Array(n).fill(false);      // covered (auto or manual)
      this.manual = new Array(n).fill(false);
      this.active = -1;                          // section the speaker is currently on
      this.expected = 0;                         // section we last prompted / expect next
      this.tokenCount = 0;
      this.tokens = [];
    }

    // Full transcript text so far (idempotent; safe to call with growing interim text).
    update(fullText) {
      const tokens = contentStems(fullText);
      this.tokens = tokens;
      const n = this.sections.length;
      const uniq = Array.from(new Set(tokens));
      for (let i = 0; i < n; i++) {
        const kws = this.sections[i].keywords;
        const total = kws.reduce((a, k) => a + k.w, 0) || 1;
        let got = 0;
        const m = new Set();
        for (const k of kws) if (uniq.some(t => stemMatch(t, k.stem))) { got += k.w; m.add(k.stem); }
        this.coverage[i] = got / total;
        this.matched[i] = m;
      }

      // where is the speaker now? (recent window)
      const win = tokens.slice(-this.opts.windowTokens);
      const scores = this.sections.map(s => {
        const total = s.keywords.reduce((a, k) => a + k.w, 0) || 1;
        let got = 0;
        for (const k of s.keywords) if (win.some(t => stemMatch(t, k.stem))) got += k.w;
        return got / total;
      });
      let best = -1, bestScore = 0;
      scores.forEach((sc, i) => {
        // small bias toward the expected section and against already-finished ones
        // finished sections need very strong evidence to become current again
        let adj = sc + (i === this.expected ? 0.05 : 0) - (this.done[i] && i !== this.active ? 0.3 : 0);
        if (adj > bestScore) { bestScore = adj; best = i; }
      });

      const prevActive = this.active;
      const newTokens = Math.max(0, tokens.length - this.tokenCount);
      const curAdj = this.active >= 0 ? (scores[this.active] - (this.done[this.active] ? 0.3 : 0)) : 0;
      if (best >= 0 && best !== this.active && bestScore >= this.opts.switchScore &&
          bestScore > curAdj + 0.08) {
        this.active = best;                      // clear evidence of a (possibly different) topic
      } else if (this.active < 0 || (this.done[this.active] && newTokens > 0)) {
        // no clear evidence: assume the speaker moved on to the next unfinished point
        const nx = this.firstUndone(Math.max(0, this.active + 1));
        this.active = nx >= 0 ? nx : this.firstUndone(0);
        if (this.active < 0) this.active = prevActive;
      }

      // credit new words to the active section
      this.tokenCount = tokens.length;
      if (this.active >= 0) this.wordsWhileActive[this.active] += newTokens;

      // moving on from a section you talked about for a while = it is finished
      if (prevActive >= 0 && this.active !== prevActive && this.wordsWhileActive[prevActive] >= this.opts.minWordsToFinish) {
        this.done[prevActive] = true;
      }
      for (let i = 0; i < n; i++) if (this.isCoveredByContent(i)) this.done[i] = true;
      if (this.active >= 0 && this.done[this.active] && this.expected === this.active) this.expected = this.nextUndoneAfter(this.active);
      return this.snapshot();
    }

    isCoveredByContent(i) {
      const kws = this.sections[i].keywords.length;
      const need = Math.min(2, kws);
      return this.coverage[i] >= this.opts.coverThreshold && this.matched[i].size >= need;
    }

    firstUndone(from) {
      for (let i = from || 0; i < this.sections.length; i++) if (!this.done[i]) return i;
      return -1;
    }
    nextUndoneAfter(i) {
      const a = this.firstUndone(i + 1);
      return a >= 0 ? a : this.firstUndone(0);
    }

    /* What to say at a pause. silenceMs = time since last speech.
     * pauseMs = end-of-thought threshold incl. user wait time. */
    decide(silenceMs, pauseMs, stuckMs) {
      if (silenceMs < pauseMs) return null;
      const cur = this.active;
      if (cur >= 0 && !this.done[cur]) {
        // topic not clearly covered yet: give them time to think
        const talkedEnough = this.wordsWhileActive[cur] >= this.opts.minWordsToFinish;
        if (silenceMs < pauseMs + (talkedEnough ? this.opts.unsureExtraMs : stuckMs)) return null;
        if (talkedEnough) {
          this.done[cur] = true; // talked about it in own words long enough: consider it finished
        } else {
          return { kind: 'continue', index: cur };
        }
      }
      const first = this.firstUndone(0);
      if (first < 0) return { kind: 'finished', index: -1 };
      const pos = Math.max(cur, this.lastDoneIndex());
      if (first < pos) return { kind: 'missed', index: first };
      return { kind: 'next', index: first };
    }

    lastDoneIndex() { let k = -1; this.done.forEach((d, i) => { if (d) k = i; }); return k; }

    markDone(i) { if (i >= 0 && i < this.done.length) { this.done[i] = true; this.manual[i] = true; } }

    // Called when a prompt for section i was spoken: we now expect the speaker there.
    expect(i) { if (i >= 0) { this.expected = i; this.active = i; } }

    snapshot() {
      return {
        active: this.active,
        expected: this.expected,
        done: this.done.slice(),
        coverage: this.coverage.slice(),
        words: this.wordsWhileActive.slice()
      };
    }
  }

  function promptText(section, kind, detailed) {
    if (!section) return '';
    if (kind === 'continue') return (detailed ? section.detail : 'Продовжуйте: ' + lowerFirst(section.topic));
    if (kind === 'missed') return 'Ви пропустили: ' + lowerFirst(section.topic) + (detailed ? '. ' + section.detail : '');
    return detailed ? (section.role === 'outro' ? 'Висновок. ' : 'Далі. ') + section.detail : section.prompt;
  }

  const api = { analyzeScript, Tracker, promptText, contentStems, stem, stemMatch, splitSentences };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PrompterCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
