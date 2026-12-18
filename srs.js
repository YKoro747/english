// Повторение по нарастающим промежуткам (упрощённый SM-2, как у Anki).
// Чистая логика без страницы: состояние карточки -> новое состояние.
// Карточка: {s:'learn'|'review', due:мс, ivl:дни, ease, step, reps, lapses, last:мс}
// Новые карточки в состоянии не хранятся, пока их не показали.
// Слово, отмеченное «Уже знаю», хранится как {s:'known', at:мс}: не показывается и не повторяется.
const SRS = (() => {
  const MIN = 60e3, DAY = 864e5;
  const STEPS = [1, 10];          // минуты: шаги заучивания новой или забытой карточки
  const START_EASE = 2.5, MIN_EASE = 1.3;

  // Начало местных суток (полночь), с поправкой «день начинается в 4 утра»:
  // занятие после полуночи считается вчерашним днём.
  function dayStart(t) {
    const d = new Date(t - 4 * 3600e3);
    d.setHours(0, 0, 0, 0);
    return d.getTime() + 4 * 3600e3;
  }
  function dayKey(t) {
    const d = new Date(t - 4 * 3600e3);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  const reviewDue = (now, ivl) => dayStart(now) + ivl * DAY;

  // g: 0 — «Не знаю», 1 — «Сомневаюсь», 2 — «Знаю»
  function grade(c, g, now) {
    c = c ? { ...c } : { s: 'learn', step: 0, ivl: 0, ease: START_EASE, reps: 0, lapses: 0 };
    c.reps++; c.last = now;
    if (c.s === 'learn') {
      if (g === 0) { c.step = 0; c.due = now + STEPS[0] * MIN; }
      else if (g === 1) { c.due = now + (c.step === 0 ? 6 : STEPS[c.step]) * MIN; }
      else {
        c.step++;
        if (c.step >= STEPS.length) {
          c.s = 'review'; c.ivl = Math.max(1, c.ivl || 1); c.due = reviewDue(now, c.ivl);
        } else c.due = now + STEPS[c.step] * MIN;
      }
    } else {
      if (g === 0) {
        c.lapses++; c.ease = Math.max(MIN_EASE, c.ease - 0.2);
        c.ivl = Math.max(1, Math.round(c.ivl * 0.5));
        c.s = 'learn'; c.step = 0; c.due = now + STEPS[0] * MIN;
      } else if (g === 1) {
        c.ease = Math.max(MIN_EASE, c.ease - 0.15);
        c.ivl = Math.max(c.ivl + 1, Math.round(c.ivl * 1.2)); c.due = reviewDue(now, c.ivl);
      } else {
        // Если повторили с опозданием и всё равно помним — засчитываем часть опоздания
        const late = Math.max(0, Math.floor((dayStart(now) - dayStart(c.due)) / DAY));
        c.ivl = Math.max(c.ivl + 1, Math.round((c.ivl + late / 2) * c.ease)); c.due = reviewDue(now, c.ivl);
      }
    }
    return c;
  }

  // Подпись «когда снова» для кнопок оценки
  function preview(c, g, now) {
    const n = grade(c, g, now), ms = n.due - now;
    if (ms < 60 * MIN) return 'через ' + Math.max(1, Math.round(ms / MIN)) + ' мин';
    const days = Math.round((dayStart(n.due) - dayStart(now)) / DAY);
    if (days <= 1) return 'завтра';
    if (days < 31) return 'через ' + days + ' дн.';
    return 'через ' + Math.round(days / 30) + ' мес.';
  }

  // Следующая карточка. words — массив слов по частоте; st — сохранённое состояние.
  function next(words, st, now, avoidId) {
    const cards = st.cards, today = dayKey(now);
    const newToday = st.day === today ? st.newToday : 0;
    const pick = list => list.find(w => w.id !== avoidId) || list[0];
    const learnDue = words.filter(w => cards[w.id]?.s === 'learn' && cards[w.id].due <= now)
      .sort((a, b) => cards[a.id].due - cards[b.id].due);
    if (learnDue.length) return { word: pick(learnDue), kind: 'learn' };
    const revDue = words.filter(w => cards[w.id]?.s === 'review' && cards[w.id].due <= now)
      .sort((a, b) => cards[a.id].due - cards[b.id].due);
    if (revDue.length) return { word: pick(revDue), kind: 'review' };
    if (newToday < st.settings.newPerDay) {
      // Выбрана группа в «Что учить» — новые слова только из неё; повторения приходят все
      const g = st.settings.group;
      const w = words.find(w => !cards[w.id] && (!g || w.group === g));
      if (w) return { word: w, kind: 'new' };
    }
    // Ничего не пора: ближайшая карточка на заучивании сегодня
    const soon = words.filter(w => cards[w.id]?.s === 'learn').sort((a, b) => cards[a.id].due - cards[b.id].due)[0];
    return { word: null, soon: soon ? { word: soon, due: cards[soon.id].due } : null };
  }

  function counts(words, st, now) {
    const c = st.cards, today = dayKey(now);
    let learn = 0, due = 0, known = 0, seen = 0, marked = 0;
    for (const w of words) {
      const x = c[w.id]; if (!x) continue;
      if (x.s === 'known') { marked++; continue; }
      seen++;
      if (x.s === 'learn') learn++;
      if (x.due <= now) due++;
      if (x.s === 'review' && x.ivl >= 21) known++;
    }
    const newToday = st.day === today ? st.newToday : 0;
    return { seen, learn, due, known, marked, newToday, total: words.length, left: words.length - seen - marked };
  }

  return { grade, preview, next, counts, dayKey, dayStart, MIN, DAY };
})();
if (typeof module !== 'undefined') module.exports = SRS;
