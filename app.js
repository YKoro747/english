// Тренажёр слов: страница. Логика повторения — srs.js, микрофон — speech.js.
{
const KEY = 'ngsl-trainer-v1', BACKUP = KEY + '-backup';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let offset = 0; // только для проверки: сдвиг времени
try { offset = +localStorage.getItem(KEY + '-debug-offset') || 0; } catch (e) {}
const now = () => Date.now() + offset;

let WORDS = [], BY = {}, st, storageOk = true;
// Группы слов (поле group в words.json, words/groups.py) — в этом порядке в Настройках и Прогрессе
const GROUP_ORDER = ['Вопросительные слова', 'Местоимения', 'Предлоги', 'Союзы и связки', 'Вспомогательные и модальные глаголы',
  'Числа и время', 'Разговорные слова', 'Глаголы', 'Существительные', 'Прилагательные', 'Наречия', 'Служебные слова'];
let GROUPS = [];
let view = 'study', cur = null, shown = false, lastId = null, undoKnown = null;

const fresh = () => ({ app: 'ngsl-trainer', v: 1, owner: '', created: Date.now(),
  settings: { newPerDay: 10, quizEvery: 10, quizSize: 5, autoplay: true, group: '' },
  cards: {}, day: '', newToday: 0, sinceQuiz: 0, recent: [], quiz: null, hist: {}, lastExport: 0, saved: 0 });

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const s = JSON.parse(raw);
    return { ...fresh(), ...s, settings: { ...fresh().settings, ...s.settings } };
  } catch (e) { storageOk = false; return fresh(); }
}
function save() {
  st.saved = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(st)); storageOk = true; }
  catch (e) { storageOk = false; }
  warn();
}
function rollDay() {
  const d = SRS.dayKey(now());
  if (st.day !== d) { st.day = d; st.newToday = 0; }
  return st.hist[d] ||= { answered: 0, quizRight: 0, quizTotal: 0 };
}

// ---------- звук ----------
const player = $('player');
// Озвучка лежит либо отдельными файлами (site/), либо упакованной в несколько файлов
// audio/pack-N.bin (папка publish/: у слова в words.json есть pk — номер пачки, off и len).
const packs = {}, urls = {};
function audioReady(id) {
  const w = BY[id];
  if (!w) return Promise.resolve(null);
  if (w.pk == null) return Promise.resolve(urls[id] = 'audio/w/' + encodeURIComponent(id) + '.mp4');
  if (urls[id]) return Promise.resolve(urls[id]);
  packs[w.pk] ||= fetch('audio/pack-' + w.pk + '.bin' + (w.ph ? '?v=' + w.ph : ''), { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
    .catch(e => { delete packs[w.pk]; throw e; });
  return packs[w.pk].then(buf => urls[id] = URL.createObjectURL(new Blob([buf.slice(w.off, w.off + w.len)], { type: 'audio/mp4' })));
}
// Заранее подготовить звук: на iPhone воспроизведение разрешено только сразу по нажатию,
// поэтому к моменту нажатия файл уже должен быть в памяти.
const prefetch = ids => ids.forEach(id => audioReady(id).catch(() => {}));
// onBlocked — вызывается, если телефон не дал запустить звук без нажатия (iPhone: NotAllowedError)
function play(id, slow, onBlocked) {
  const w = BY[id];
  const go = url => {
    player.src = url;
    player.preservesPitch = true;
    player.playbackRate = slow ? 0.7 : 1;
    player.onerror = () => speakFallback(w.en, slow);
    player.play().catch(e => (e?.name === 'NotAllowedError' && onBlocked) ? onBlocked() : speakFallback(w.en, slow));
  };
  if (urls[id]) return go(urls[id]);
  audioReady(id).then(go, () => speakFallback(w.en, slow));
}
function speakFallback(text, slow) {
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; u.rate = slow ? 0.6 : 0.9;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}

// ---------- проверка слова: поле ответа (диктовка с клавиатуры iPhone или печать) ----------
// Распознавание речи через страницу в Safari iOS срабатывает один раз, потом держит микрофон (проверено
// 17.12), поэтому проверка идёт через встроенную диктовку клавиатуры: 🎤 на клавиатуре или печать.
// answerBox(box, w, onDone): показать в box поле с фокусом; onDone({verdict, best}) — после проверки.
const AUTO_MS = 1500;
function answerBox(box, w, onDone) {
  player.pause();
  box.innerHTML = `<div class="ans-hint">Нажмите 🎤 на клавиатуре и скажите слово — или напечатайте</div>
    <div class="ans"><input id="ansIn" type="text" lang="en" inputmode="text" enterkeyhint="done"
      autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Ваш ответ по-английски">
    <button class="main" id="ansGo">Проверить</button></div>`;
  const inp = box.querySelector('#ansIn'), go = box.querySelector('#ansGo');
  inp.focus();                              // в том же нажатии — тогда iPhone сразу показывает клавиатуру
  let t, whole = false, fired = false;
  const check = () => {
    clearTimeout(t);
    const v = inp.value.trim();
    if (!v || fired) { if (!v) inp.focus(); return; }
    fired = true;
    inp.blur();                             // убрать клавиатуру, чтобы не закрывала кнопки оценки
    const r = Speech.judge(w.en, [v]);
    box.innerHTML = '';
    onDone({ verdict: r.verdict, best: v });
  };
  // Автопроверка: диктовка (и подсказка клавиатуры) вставляет слово целиком. Если текст пришёл сразу
  // несколькими буквами и потом 1,5 с не меняется — проверяем сами. Побуквенную печать не торопим:
  // её проверяют «Проверить» или Enter.
  let prev = '';
  inp.addEventListener('input', () => {
    const v = inp.value;
    if (v.length - prev.length >= 2 || (v && !prev && v.length >= 2)) whole = true;
    prev = v;
    clearTimeout(t);
    if (whole && v.trim()) t = setTimeout(check, AUTO_MS);
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); check(); } });
  go.onclick = check;
}

// ---------- шапка и предупреждения ----------
function header() {
  $('who').textContent = st.owner ? st.owner : '';
  if (!WORDS.length) return;
  rollDay();
  const c = SRS.counts(WORDS, st, now());
  $('today').textContent = `Новых сегодня ${c.newToday} из ${st.settings.newPerDay} · пора повторить ${c.due}` +
    (st.settings.group ? ` · ${st.settings.group}` : '');
}
function warn() {
  const w = $('warn');
  const days = st.lastExport ? Math.floor((Date.now() - st.lastExport) / SRS.DAY) : null;
  const seen = Object.keys(st.cards).length;
  if (!storageOk) {
    w.innerHTML = '<b>Прогресс не сохраняется</b> в этом браузере (возможно, включён частный режим Safari). Откройте страницу в обычном окне.';
    w.hidden = false;
  } else if (seen >= 20 && (days === null || days >= 7)) {
    w.innerHTML = `Сохраните копию прогресса — ${days === null ? 'копии ещё не было' : 'последняя ' + days + ' дн. назад'}. <button id="goExport">Сохранить</button>`;
    w.hidden = false;
    $('goExport').onclick = () => { location.hash = '#progress'; setTimeout(() => $('exportBtn')?.scrollIntoView(), 50); };
  } else w.hidden = true;
}

// ---------- занятие ----------
function study() {
  const el = $('study');
  rollDay();
  if (!st.owner && !st.skipName) {
    el.innerHTML = `<div class="card"><div class="ru">Добро пожаловать!</div>
      <p class="hint">Прогресс хранится только на этом устройстве. Чтобы не перепутать, чей он, напишите имя.</p>
      <label for="nm">Имя</label><input id="nm" autocomplete="off">
      <div class="row"><button class="main" id="nmOk">Начать</button><button id="nmSkip">Без имени</button></div></div>`;
    $('nmOk').onclick = () => { st.owner = $('nm').value.trim(); if (!st.owner) st.skipName = true; save(); render(); };
    $('nmSkip').onclick = () => { st.skipName = true; save(); render(); };
    return;
  }
  if (st.quiz) return quiz();
  if (!cur) {
    const n = SRS.next(WORDS, st, now(), lastId);
    cur = n.word ? n : null;
    if (!cur) return done(n.soon);
  }
  const w = cur.word, c = st.cards[w.id];
  prefetch([w.id]);
  const kind = { new: 'Новое слово', learn: 'Заучивание', review: 'Повторение' }[cur.kind];
  const knownBtn = cur.kind === 'new' ? '<button id="known" class="known">Уже знаю — больше не показывать</button>' : '';
  const undo = undoKnown && BY[undoKnown] ? `<div class="undo">«${esc(BY[undoKnown].en)}» больше не покажу. <button id="undoK">Вернуть</button></div>` : '';
  const canSay = true;                        // поле ответа работает в любом браузере
  if (!shown) {
    el.innerHTML = `${undo}<div class="card"><div class="kind"><span>${kind}</span><span>№ ${w.rank}</span></div>
      <div class="ru">${esc(w.ru)}</div>
      <div class="hint">${canSay ? 'Вспомните английское слово. Нажмите «Сказать и проверить» и скажите его через 🎤 на клавиатуре (или напечатайте). Или просто откройте ответ.' : 'Вспомните английское слово и скажите его вслух.'}</div>
      <div class="row front-btns" style="margin-top:auto">
        ${canSay ? '<button class="main" id="fsay">Сказать и проверить</button>' : ''}
        <button ${canSay ? '' : 'class="main"'} id="show">Показать ответ</button></div>
      <div id="fAns"></div><div id="fOut" class="muted"></div>${knownBtn}</div>`;
    $('show').onclick = reveal;
    if (canSay) $('fsay').onclick = () => frontSay(w);
    studyExtras(w);
    return;
  }
  // Итог проверки на лицевой стороне и рекомендуемая оценка (ставит сам ученик)
  const chk = cur.check;
  const recG = chk ? { ok: 2, close: 1, no: 0 }[chk.verdict] : -1;
  const chkHtml = !chk ? '' : chk.verdict === 'ok'
    ? `<div class="check ok">Верно — Ваш ответ «${esc(chk.best)}»</div>`
    : `<div class="check ${chk.verdict}">${chk.verdict === 'close' ? 'Почти' : 'Не то'} — правильно: <b>${esc(w.en)}</b>${chk.best ? `. Ваш ответ «${esc(chk.best)}»` : ''}</div>`;
  const t = now();
  el.innerHTML = `<div class="card"><div class="kind"><span>${kind}</span><span>№ ${w.rank}</span></div>
    ${chkHtml}
    <div class="en">${esc(w.en)}</div>
    <div class="ru" style="font-size:20px;font-weight:600">${esc(w.ru)}</div>
    ${w.ex ? `<div class="ex"><div class="ex-en">${esc(w.ex.en)}</div><div class="ex-ru">${esc(w.ex.ru)}</div></div>` : ''}
    ${w.note ? `<div class="note">${esc(w.note)}</div>` : ''}
    <div class="row"><button id="pl">Послушать</button><button id="sl">Медленно</button></div>
    <div class="speech" id="sp"></div>${knownBtn}</div>
    <div class="grades">
      ${['Не знаю', 'Сомневаюсь', 'Знаю'].map((t0, g) => `<button class="g${g}${g === recG ? ' rec' : ''}" data-g="${g}">${t0}<small>${g === recG ? 'советую · ' : ''}${SRS.preview(c, g, t)}</small></button>`).join('')}
    </div>`;
  $('pl').onclick = () => play(w.id, false);
  $('sl').onclick = () => play(w.id, true);
  el.querySelectorAll('.grades button').forEach(b => b.onclick = () => answer(+b.dataset.g));
  speechBlock($('sp'), w);
  studyExtras(w);
}
function studyExtras(w) {
  if ($('known')) $('known').onclick = () => markKnown(w.id);
  if ($('undoK')) $('undoK').onclick = () => { const id = undoKnown; unmarkKnown(id); cur = null; shown = false; render(); };
}
// «Уже знаю»: слово уходит из показа и повторений, дневную норму новых не расходует
function markKnown(id) {
  st.cards[id] = { s: 'known', at: now() };
  undoKnown = id; lastId = id; cur = null; shown = false;
  save(); render();
}
function unmarkKnown(id) {
  if (st.cards[id]?.s === 'known') delete st.cards[id];
  if (undoKnown === id) undoKnown = null;
  save();
}
function reveal() {
  shown = true; study();
  if (st.settings.autoplay) play(cur.word.id, false, blockedHint);
}
// Звук не запустился сам (iPhone разрешает звук только по нажатию) — выделить «Послушать»
function blockedHint() {
  const b = $('pl'); if (!b) return;
  b.classList.add('pulse'); b.textContent = '▶ Послушать';
  b.addEventListener('click', () => { b.classList.remove('pulse'); b.textContent = 'Послушать'; }, { once: true });
}
// «Сказать и проверить» на лицевой стороне: поле ответа, затем открыть ответ с пометкой
function frontSay(w) {
  const my = cur;
  $('fsay').hidden = true;
  answerBox($('fAns'), w, r => {
    if (cur !== my) return;                       // за это время ушли на другую карточку
    cur.check = r;
    shown = true; study();
    play(w.id, false, blockedHint);              // после проверки слово звучит; на iPhone — по «Послушать»
  });
}
function answer(g) {
  const w = cur.word, h = rollDay();
  undoKnown = null;
  st.cards[w.id] = SRS.grade(st.cards[w.id], g, now());
  if (cur.kind === 'new') st.newToday++;
  h.answered++;
  st.recent = [w.id, ...st.recent.filter(x => x !== w.id)].slice(0, st.settings.quizEvery);
  st.sinceQuiz++;
  if (st.sinceQuiz >= st.settings.quizEvery) st.quiz = makeQuiz();
  lastId = w.id; cur = null; shown = false;
  save(); render();
}
function done(soon) {
  const el = $('study'), c = SRS.counts(WORDS, st, now());
  let txt = 'На сегодня всё. Новые слова и повторения появятся завтра.';
  if (c.left === 0 && !soon) txt = 'Все слова пройдены! Повторения будут появляться по расписанию.';
  // Выбрана группа, и новых слов в ней не осталось — предложить вернуться к общему порядку
  const g = st.settings.group, groupEmpty = g && !WORDS.some(w => w.group === g && !st.cards[w.id]);
  const groupHtml = groupEmpty ? `<p class="hint">В группе «${esc(g)}» новые слова кончились.</p><button class="main" id="allBack">Учить все слова по порядку</button>` : '';
  if (groupEmpty && c.newToday < st.settings.newPerDay && !soon) txt = 'Новых слов в выбранной группе больше нет.';
  let soonHtml = '';
  if (soon) {
    const m = Math.max(1, Math.ceil((soon.due - now()) / SRS.MIN));
    txt = `Сейчас повторять нечего. Следующая карточка — через ${m} мин.`;
    soonHtml = '<button id="early">Повторить её сейчас</button>';
  }
  el.innerHTML = `<div class="card center"><div class="ru">${esc(txt)}</div>
    <p class="hint">Сегодня: новых ${c.newToday} из ${st.settings.newPerDay}, ответов ${st.hist[st.day]?.answered || 0}.</p>
    ${groupHtml}${soonHtml}<button id="more">Ещё 5 новых слов сегодня</button></div>`;
  if (groupEmpty) $('allBack').onclick = () => { st.settings.group = ''; save(); header(); render(); };
  if (soon) $('early').onclick = () => { cur = { word: soon.word, kind: 'learn' }; shown = false; study(); };
  $('more').onclick = () => { st.newToday = Math.max(0, st.newToday - 5); save(); render(); };
  if (soon) { clearTimeout(done.t); done.t = setTimeout(() => view === 'study' && !cur && render(), Math.min(60e3, soon.due - now() + 500)); }
}

// ---------- запись и распознавание (оболочка вокруг speech.js) ----------
function speechBlock(el, w) {
  const a = Speech.available();
  a.recognize = true;                       // проверка — через поле ответа, есть везде
  // Две независимые кнопки, у каждой — своя подсказка. Нажимать можно любую, в любом порядке.
  el.innerHTML = `<div class="row">
      ${a.recognize ? '<div class="sp-col"><button id="say">Сказать и проверить</button><div class="sp-hint">Скажите слово через 🎤 на клавиатуре — телефон ответит, понял ли он Вас</div></div>' : ''}
      ${a.record ? '<div class="sp-col"><button id="rec">Записать себя</button><div class="sp-hint">Запишите и послушайте себя, сравните с диктором</div></div>' : ''}
    </div><div id="spAns"></div><div id="spOut" class="muted"></div>
    <audio id="mine" controls hidden style="width:100%"></audio>`;
  const out = $('spOut'), say = $('say'), rec = $('rec'), mine = $('mine');
  if (say) say.onclick = () => {
    if (rec?.dataset.on) return;
    say.disabled = true;
    out.textContent = '';
    answerBox($('spAns'), w, r => {
      if (!say.isConnected) return;
      const v = { ok: ['v-ok', 'Верно'], close: ['v-close', 'Почти'], no: ['v-no', 'Не то'] }[r.verdict];
      out.innerHTML = `<span class="verdict ${v[0]}">${v[1]}</span> — Ваш ответ «${esc(r.best)}»` +
        (r.verdict === 'ok' ? '' : ` · правильно: <b>${esc(w.en)}</b>`);
      say.disabled = false;
    });
  };
  if (rec) rec.onclick = async () => {
    if (rec.dataset.on) { rec._r?.stop(); return; }
    if (rec.dataset.busy) return;
    rec.dataset.busy = 1; if (say) say.disabled = true;
    try {
      player.pause();
      const r = await Speech.record(5000);
      rec._r = r; rec.dataset.on = 1; rec.textContent = '● Говорите… Стоп'; rec.classList.add('live');
      out.textContent = 'Говорите…' + (r.label ? ' (микрофон: ' + r.label + ')' : '');
      const res = await r.done;
      if (!mine?.isConnected) return;
      mine.dataset.url = res.url; mine.src = res.url; mine.hidden = false; mine.play().catch(() => {});
      out.textContent = 'Сравните со звучанием: «Послушать», затем своя запись.';
    } catch (e) {
      out.textContent = 'Запись не удалась: ' + (e.name === 'NotAllowedError' ? 'нет разрешения на микрофон.' : (e.message || e.name));
    } finally {
      delete rec.dataset.on; delete rec.dataset.busy;
      rec.textContent = 'Записать себя'; rec.classList.remove('live');
      if (say) say.disabled = false;
    }
  };
}

// ---------- проверка через N карточек ----------
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function makeQuiz() {
  const ids = shuffle(st.recent).slice(0, st.settings.quizSize);
  const seenPool = Object.keys(st.cards).filter(id => BY[id]);
  const items = ids.map((id, k) => {
    const pool = shuffle((seenPool.length >= 8 ? seenPool : WORDS.slice(0, 60).map(w => w.id)).filter(x => x !== id));
    return { type: k % 2 ? 'audio2ru' : 'ru2en', id, options: shuffle([id, ...pool.slice(0, 3)]), picked: null };
  });
  return { items, i: 0, right: 0 };
}
function quiz() {
  const q = st.quiz, el = $('study');
  prefetch(q.items.map(it => it.id));
  if (q.i >= q.items.length) {
    el.innerHTML = `<div class="card center"><div class="kind"><span>Проверка</span></div>
      <div class="ru">${q.right} из ${q.items.length}</div>
      <p class="hint">${q.right === q.items.length ? 'Отлично!' : 'Ошибочные слова вернутся на заучивание.'}</p>
      <button class="main" id="qEnd">Продолжить занятие</button></div>`;
    $('qEnd').onclick = () => { st.quiz = null; st.sinceQuiz = 0; save(); render(); };
    return;
  }
  const it = q.items[q.i], w = BY[it.id];
  const ask = it.type === 'ru2en'
    ? `<div class="hint">Как это по-английски?</div><div class="ru">${esc(w.ru)}</div>`
    : `<div class="hint">Послушайте и выберите перевод</div><button id="qPlay">Послушать ещё раз</button>`;
  el.innerHTML = `<div class="card"><div class="kind"><span>Проверка</span><span>${q.i + 1} из ${q.items.length}</span></div>${ask}
    <div>${it.options.map(id => `<button class="opt" data-id="${esc(id)}">${esc(it.type === 'ru2en' ? BY[id].en : BY[id].ru)}</button>`).join('')}</div>
    <button class="main" id="qNext" ${it.picked ? '' : 'hidden'}>Дальше</button></div>`;
  if (it.type === 'audio2ru') { $('qPlay').onclick = () => play(it.id); if (!it.picked) play(it.id); }
  const mark = () => el.querySelectorAll('.opt').forEach(b => {
    if (b.dataset.id === it.id) b.classList.add('right');
    else if (b.dataset.id === it.picked) b.classList.add('wrong');
    b.disabled = true;
  });
  if (it.picked) mark();
  el.querySelectorAll('.opt').forEach(b => b.onclick = () => {
    if (it.picked) return;
    it.picked = b.dataset.id;
    const h = rollDay(); h.quizTotal++;
    if (it.picked === it.id) { q.right++; h.quizRight++; }
    else st.cards[it.id] = SRS.grade(st.cards[it.id], 0, now());
    if (it.type === 'ru2en') play(it.id);
    save(); mark(); $('qNext').hidden = false; $('qNext').focus();
  });
  $('qNext').onclick = () => { q.i++; save(); render(); };
}

// ---------- прогресс, копия ----------
function progress() {
  const c = SRS.counts(WORDS, st, now()), el = $('progress');
  const last7 = Object.entries(st.hist).sort().slice(-7);
  const qr = last7.reduce((a, [, h]) => [a[0] + h.quizRight, a[1] + h.quizTotal], [0, 0]);
  const hard = WORDS.filter(w => (st.cards[w.id]?.lapses || 0) >= 2).sort((a, b) => st.cards[b.id].lapses - st.cards[a.id].lapses).slice(0, 12);
  const pct = Math.round(100 * (c.seen + c.marked) / c.total);
  const marked = WORDS.filter(w => st.cards[w.id]?.s === 'known');
  el.innerHTML = `<h2>${st.owner ? esc(st.owner) + ': прогресс' : 'Прогресс'}</h2>
    <div class="muted">Пройдено ${c.seen + c.marked} из ${c.total} слов (${pct} %)${c.marked ? `, из них ${c.marked} отмечены как известные` : ''}</div>
    <div class="bar-out"><div class="bar-in" style="width:${pct}%"></div></div>
    <div class="stats">
      <div class="stat"><b>${c.known}</b>знаю твёрдо (повтор реже раза в 3 недели)</div>
      <div class="stat"><b>${c.learn}</b>на заучивании</div>
      <div class="stat"><b>${c.due}</b>пора повторить</div>
      <div class="stat"><b>${qr[1] ? Math.round(100 * qr[0] / qr[1]) + ' %' : '—'}</b>верно в проверках за 7 дней</div>
      <div class="stat"><b>${c.marked}</b>отмечено как известные</div>
    </div>
    ${marked.length ? `<details class="marked"><summary>Отмечено как известные: ${marked.length}</summary>
      <p class="muted">Эти слова не показываются и не повторяются. Нажмите «Вернуть», чтобы слово снова пришло как новое.</p>
      <ul class="hard">${marked.map(w => `<li><span><b>${esc(w.en)}</b> — ${esc(w.ru)}</span><button class="back" data-id="${esc(w.id)}">Вернуть</button></li>`).join('')}</ul></details>` : ''}
    <h2>По группам</h2>
    <table class="groups"><tr><th>Группа</th><th>Слов</th><th>Выучено</th><th>В работе</th><th>Уже знаю</th></tr>
      ${GROUPS.map(g => { const ws = WORDS.filter(w => w.group === g), n = s => ws.filter(w => st.cards[w.id]?.s === s).length;
        return `<tr${g === st.settings.group ? ' class="cur"' : ''}><td>${esc(g)}</td><td>${ws.length}</td><td>${n('review')}</td><td>${n('learn')}</td><td>${n('known')}</td></tr>`; }).join('')}
    </table>
    <p class="muted">Выучено — слово на повторении; в работе — на заучивании.</p>
    ${hard.length ? `<h2>Трудные слова</h2><ul class="hard">${hard.map(w => `<li><b>${esc(w.en)}</b> — ${esc(w.ru)}</li>`).join('')}</ul>` : ''}
    <h2>Копия прогресса</h2>
    <p class="muted">Прогресс хранится только в этом браузере. Сохраняйте копию раз в неделю — и чтобы перенести занятия на другое устройство (например, с Mac на iPhone).
    ${st.lastExport ? 'Последняя копия: ' + new Date(st.lastExport).toLocaleDateString('ru-RU') + '.' : 'Копий ещё не было.'}</p>
    <div class="row"><button class="main" id="exportBtn">Сохранить файлом</button><button id="copyBtn">Скопировать текстом</button></div>
    <label for="imp">Загрузить копию</label>
    <input type="file" id="imp" accept=".json,application/json,text/plain">
    <textarea id="impTxt" placeholder="…или вставьте сюда скопированный текст"></textarea>
    <button id="impBtn">Загрузить из текста</button>
    <p id="impOut" class="muted"></p>`;
  el.querySelectorAll('button.back').forEach(b => b.onclick = () => {
    unmarkKnown(b.dataset.id); cur = null; shown = false;
    progress(); const d = el.querySelector('details.marked'); if (d) d.open = true;
    header();
  });
  $('exportBtn').onclick = () => {
    const blob = new Blob([exportText()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Английский прогресс ${st.owner || ''} ${SRS.dayKey(now())}.json`.replace(/\s+/g, ' ');
    document.body.append(a); a.click(); a.remove();
    st.lastExport = Date.now(); save(); progress();
  };
  $('copyBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(exportText()); st.lastExport = Date.now(); save(); $('impOut').textContent = 'Скопировано. Вставьте текст в Заметки или письмо себе.'; }
    catch (e) { $('impOut').textContent = 'Не удалось скопировать: ' + e.message; }
  };
  $('imp').onchange = async e => { const f = e.target.files[0]; if (f) importText(await f.text()); e.target.value = ''; };
  $('impBtn').onclick = () => importText($('impTxt').value);
}
const exportText = () => JSON.stringify({ ...st, quiz: null, exportedAt: Date.now() });
function importText(txt) {
  const out = $('impOut');
  let s;
  try { s = JSON.parse(txt.trim()); } catch (e) { out.textContent = 'Это не копия прогресса (текст не читается).'; return; }
  if (s?.app !== 'ngsl-trainer' || typeof s.cards !== 'object') { out.textContent = 'Это не копия прогресса тренажёра.'; return; }
  const n = Object.keys(s.cards).length, mine = Object.keys(st.cards).length;
  const when = s.exportedAt ? new Date(s.exportedAt).toLocaleString('ru-RU') : 'неизвестно когда';
  const other = s.owner && st.owner && s.owner !== st.owner ? `\n\nВНИМАНИЕ: это прогресс «${s.owner}», а сейчас здесь «${st.owner}».` : '';
  if (!confirm(`Загрузить копию${s.owner ? ' «' + s.owner + '»' : ''} от ${when}: ${n} слов?\nТекущий прогресс здесь (${mine} слов) будет заменён; его копия сохранится в браузере.${other}`)) return;
  try { localStorage.setItem(BACKUP, JSON.stringify(st)); } catch (e) {}
  st = { ...fresh(), ...s, settings: { ...fresh().settings, ...s.settings }, quiz: null };
  delete st.exportedAt;
  cur = null; shown = false; undoKnown = null;
  save(); render(); $('impOut').textContent = 'Загружено: ' + n + ' слов.';
}

// ---------- настройки ----------
async function settings() {
  const el = $('settings'), s = st.settings, a = Speech.available();
  el.innerHTML = `<h2>Настройки</h2>
    <label for="sOwner">Имя (чей прогресс)</label><input id="sOwner" value="${esc(st.owner)}" autocomplete="off">
    <label for="sNew">Новых слов в день</label>
    <select id="sNew">${[5, 10, 15, 20].map(n => `<option ${n === s.newPerDay ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <label for="sGroup">Что учить</label>
    <select id="sGroup"><option value="">Все слова по порядку</option>
      ${GROUPS.map(g => { const left = WORDS.filter(w => w.group === g && !st.cards[w.id]).length;
        return `<option value="${esc(g)}" ${g === s.group ? 'selected' : ''}>${esc(g)} (новых: ${left})</option>`; }).join('')}</select>
    <p class="muted" style="margin-top:4px">Влияет только на новые слова; повторения приходят все, как прежде.</p>
    <label for="sQuiz">Проверка — после каждых … карточек</label>
    <select id="sQuiz">${[5, 10, 15, 20].map(n => `<option ${n === s.quizEvery ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <label><input type="checkbox" id="sAuto" ${s.autoplay ? 'checked' : ''} style="width:auto;min-height:0;margin-right:8px">Произносить слово при показе ответа</label>
    <div id="micBox"></div>
    <h2>Проверка произношения</h2>
    <p class="muted">Запись голоса: ${a.record ? 'есть' : 'нет'} · проверка слова — диктовкой с клавиатуры (🎤) или печатью${a.standalone ? ' · открыто значком «Домой»' : ''}.
    Диктовку включают: Настройки → Основные → Клавиатура → «Включить диктовку».</p>
    <h2>Сброс</h2>
    <p class="muted">Начать всё сначала на этом устройстве. Перед сбросом сохраняется копия в браузере.</p>
    <button id="reset">Сбросить прогресс</button>
    <p class="muted" style="margin-top:24px">Слова: New General Service List-Spoken 1.2 (Browne C., Culligan B.), лицензия CC BY-SA 4.0. Перевод и подбор — для личных занятий.</p>`;
  $('sOwner').onchange = e => { st.owner = e.target.value.trim(); save(); header(); };
  $('sNew').onchange = e => { s.newPerDay = +e.target.value; save(); header(); };
  $('sQuiz').onchange = e => { s.quizEvery = +e.target.value; save(); };
  $('sGroup').onchange = e => { s.group = e.target.value; if (cur?.kind === 'new') { cur = null; shown = false; } save(); header(); };
  $('sAuto').onchange = e => { s.autoplay = e.target.checked; save(); };
  $('reset').onclick = () => {
    if (!confirm('Сбросить весь прогресс на этом устройстве? Копия сохранится в браузере, но лучше сначала сохранить её файлом (Прогресс → Сохранить файлом).')) return;
    try { localStorage.setItem(BACKUP, JSON.stringify(st)); } catch (e) {}
    const owner = st.owner; st = fresh(); st.owner = owner; cur = null; shown = false; save(); location.hash = '#study'; render();
  };
  if (a.record) {
    const list = await Speech.mics();
    if (list.length > 1) {
      $('micBox').innerHTML = `<label for="sMic">Микрофон для записи</label><select id="sMic"><option value="">как в системе</option>
        ${list.map(m => `<option value="${esc(m.id)}" ${m.id === Speech.getMic() ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
        <p class="muted">Распознавание речи всегда слушает микрофон, выбранный в системе.</p>`;
      $('sMic').onchange = e => Speech.setMic(e.target.value);
    }
  }
}

// ---------- переключение разделов ----------
function render() {
  Speech.stopAll?.();   // запись или распознавание с прошлой карточки не должны держать микрофон
  view = (location.hash || '#study').slice(1);
  if (!['study', 'progress', 'settings'].includes(view)) view = 'study';
  for (const v of ['study', 'progress', 'settings']) $(v).hidden = v !== view;
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.v === view));
  header(); warn();
  if (!WORDS.length) return;
  ({ study, progress, settings })[view]();
}
addEventListener('hashchange', render);
// Клавиши на Mac: пробел — показать ответ, 1/2/3 — оценка, L — послушать
addEventListener('keydown', e => {
  if (view !== 'study' || st.quiz || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === ' ' && cur && !shown) { e.preventDefault(); reveal(); }
  else if (shown && ['1', '2', '3'].includes(e.key)) answer(+e.key - 1);
  else if (shown && e.key.toLowerCase() === 'l') play(cur.word.id);
  else if (cur?.kind === 'new' && e.key.toLowerCase() === 'k') markKnown(cur.word.id);
});
// Прогресс изменён в другой вкладке — подхватить, чтобы не затереть
addEventListener('storage', e => { if (e.key === KEY) { st = load(); cur = null; shown = false; undoKnown = null; render(); } });
// Вернулись к странице на другой день — обновить очередь
// Поле ответа открыто (идёт диктовка или печать) — карточку не перерисовывать
document.addEventListener('visibilitychange', () => { if (!document.hidden && !shown && !document.getElementById('ansIn')) { cur = null; render(); } });

st = load();
navigator.storage?.persist?.().catch(() => {});
render();
$('study').innerHTML = '<p class="muted">Загружаю слова…</p>';
fetch('data/words.json', { cache: 'no-cache' }).then(r => r.json()).then(list => {
  WORDS = list; BY = Object.fromEntries(list.map(w => [w.id, w]));
  const have = new Set(list.map(w => w.group).filter(Boolean));
  GROUPS = [...GROUP_ORDER.filter(g => have.has(g)), ...[...have].filter(g => !GROUP_ORDER.includes(g))];
  if (st.settings.group && !have.has(st.settings.group)) { st.settings.group = ''; save(); }
  for (const id of Object.keys(st.cards)) if (!BY[id]) delete st.cards[id];
  render();
}).catch(e => { $('study').innerHTML = '<p>Не удалось загрузить список слов: ' + esc(e.message) + '</p>'; });
}
