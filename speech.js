// Запись голоса и распознавание речи — отдельная часть тренажёра.
// Окончательное устройство решим после проверки пробной страницы на iPhone;
// остальная страница пользуется только Speech.available(), Speech.record(), Speech.recognize(), Speech.mics().
const Speech = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const md = navigator.mediaDevices;
  const MIC_KEY = 'ngsl-trainer-mic';
  let micId = '';
  // Всё, что держит микрофон: открытые потоки и идущая запись. release() отпускает всё сразу.
  // На iPhone распознавание речи не может взять микрофон, пока его держит запись (ошибка audio-capture).
  const streams = new Set();
  let recorder = null, recog = null;
  function release() {
    if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch (e) {} }
    recorder = null;
    streams.forEach(s => s.getTracks().forEach(t => t.stop()));
    streams.clear();
  }
  function stopAll() {
    release();
    if (recog) { try { recog.abort(); } catch (e) {} recog = null; }
  }
  try { micId = localStorage.getItem(MIC_KEY) || ''; } catch (e) {}

  const available = () => ({
    record: !!(window.isSecureContext && md?.getUserMedia && window.MediaRecorder),
    recognize: !!SR,
    standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  });

  // Список микрофонов (на iPhone он из одного пункта — система выбирает сама)
  // Какой микрофон сейчас слушает: название запоминается при записи; иначе — из списка устройств
  // (названия браузер отдаёт только после разрешения на микрофон). Пустая строка — неизвестно.
  let lastLabel = '';
  async function inputLabel() {
    if (lastLabel) return lastLabel;
    try {
      const ins = (await md.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.label);
      return (ins.find(d => d.deviceId === 'default') || ins[0])?.label || '';
    } catch (e) { return ''; }
  }
  // Гарнитура (проводные наушники с микрофоном) — по названию устройства ввода.
  // true — гарнитура, false — встроенный микрофон, null — определить нельзя.
  function isHeadset(label) {
    if (!label) return null;
    if (/headset|headphone|earpod|earphone|наушн|гарнитур|lightning|usb|wired|проводн|внешн|external/i.test(label)) return true;
    if (/iphone|ipad|built-?in|встроен/i.test(label)) return false;
    return null;
  }
  async function mics() {
    try {
      return (await md.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId)
        .map(d => ({ id: d.deviceId, label: d.label || 'микрофон' }));
    } catch (e) { return []; }
  }
  function setMic(id) { micId = id || ''; try { localStorage.setItem(MIC_KEY, micId); } catch (e) {} }
  const getMic = () => micId;

  // Запись своего голоса: идёт, пока не вызван stop() или не прошло maxMs.
  // Возвращает {stop, done: Promise<{url, label}>}. Микрофон выключается сразу после записи —
  // это важно для наушников Bluetooth (иначе они остаются в «телефонном» режиме).
  async function record(maxMs = 6000) {
    let s;
    try {
      s = await md.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
    } catch (e) {
      if (micId && e.name === 'OverconstrainedError') { setMic(''); s = await md.getUserMedia({ audio: true }); }
      else throw e;
    }
    streams.add(s);
    const free = () => { s.getTracks().forEach(t => t.stop()); streams.delete(s); };
    const label = s.getAudioTracks()[0]?.label || '';
    if (label) lastLabel = label;
    const mt = ['audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    let r;
    try { r = new MediaRecorder(s, mt ? { mimeType: mt } : {}); } catch (e) { free(); throw e; }
    recorder = r;
    const parts = [];
    let timer, guard, hard;
    const done = new Promise((res, rej) => {
      r.ondataavailable = e => e.data.size && parts.push(e.data);
      // Страховка: запись не сообщила об окончании — отпустить микрофон и сбросить состояние
      hard = setTimeout(() => { free(); if (recorder === r) recorder = null; rej(new Error('timeout')); }, maxMs + 3000);
      r.onstop = () => {
        clearTimeout(timer); clearTimeout(guard); clearTimeout(hard); free();
        if (recorder === r) recorder = null;
        res({ url: URL.createObjectURL(new Blob(parts, { type: r.mimeType })), label });
      };
      r.onerror = e => { clearTimeout(timer); clearTimeout(guard); clearTimeout(hard); free(); if (recorder === r) recorder = null; rej(e.error || new Error('record-error')); };
    });
    const stop = () => {
      if (r.state !== 'inactive') r.stop();
      // Подстраховка: если запись не сообщила об окончании, микрофон всё равно отпускаем
      guard = setTimeout(free, 1500);
    };
    try { r.start(); } catch (e) { free(); recorder = null; throw e; }
    timer = setTimeout(stop, maxMs);
    return { stop, done };
  }

  // Распознавание: что услышал компьютер и насколько это близко к ожидаемому.
  // Возвращает {heard:[варианты], verdict:'ok'|'close'|'no', best}
  // Распознавание: что услышал телефон и насколько это близко к ожидаемому.
  // Возвращает {heard:[варианты], verdict:'ok'|'close'|'no', best, log:[события]}.
  // Страховка от зависания (iPhone иногда не присылает конец распознавания): через LISTEN_MS
  // распознавание останавливается само, ещё через GRACE_MS — сброс принудительно (ошибка 'timeout').
  const LISTEN_MS = 6000, GRACE_MS = 2000;
  function recognize(expected) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject(new Error('no-recognition'));
      release();                          // запись и её поток — отпустить до распознавания
      if (recog) { try { recog.abort(); } catch (e) {} }
      const r = recog = new SR();
      r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 10; r.continuous = false;
      const t0 = Date.now(), log = [], heard = [];
      const note = (ev, x) => log.push(((Date.now() - t0) / 1000).toFixed(1) + ' с ' + ev + (x ? ': ' + x : ''));
      let settled = false, t1, t2, t3;
      const finish = (ok, val) => {
        if (settled) return; settled = true;
        clearTimeout(t1); clearTimeout(t2); clearTimeout(t3);
        if (recog === r) recog = null;
        if (ok) resolve(val); else { val.log = log; reject(val); }
      };
      ['audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend'].forEach(ev => { r['on' + ev] = () => note(ev); });
      r.onresult = e => {
        // Берём все варианты всех окончательных результатов
        for (let k = e.resultIndex || 0; k < e.results.length; k++) {
          const res = e.results[k];
          if (res.isFinal === false) continue;
          for (let i = 0; i < res.length; i++) {
            const t = (res[i].transcript || '').trim();
            note('результат ' + k + '.' + i, '«' + t + '»' + (res[i].confidence ? ' ' + res[i].confidence.toFixed(2) : ''));
            if (t && !heard.includes(t)) heard.push(t);
          }
        }
        // Результат есть, а конец может не прийти (iPhone) — не ждать дольше 1,2 с
        clearTimeout(t3);
        if (heard.length) t3 = setTimeout(() => { note('конец не пришёл, беру результат'); try { r.abort(); } catch (e) {} finish(true, { ...judge(expected, heard), log }); }, 1200);
      };
      r.onerror = e => { note('ошибка', e.error); if (!heard.length) finish(false, new Error(e.error || 'error')); };
      r.onend = () => {
        note('конец');
        heard.length ? finish(true, { ...judge(expected, heard), log }) : finish(false, new Error('no-speech'));
      };
      t1 = setTimeout(() => {
        note('остановка по времени');
        try { r.stop(); } catch (e) {}
        t2 = setTimeout(() => {
          note('принудительный сброс');
          try { r.abort(); } catch (e) {}
          heard.length ? finish(true, { ...judge(expected, heard), log }) : finish(false, new Error('timeout'));
        }, GRACE_MS);
      }, LISTEN_MS);
      note('старт');
      try { r.start(); } catch (e) { finish(false, e); }
    });
  }

  // Созвучия: короткие слова распознаватель часто пишет иначе («be» → «bee», «B»).
  // Любой вариант, совпавший со словом или его созвучием, — «Верно».
  const SOUNDS_LIKE = {
    be: ['bee', 'b'], i: ['eye', 'aye', 'ai'], a: ['uh', 'ah', 'eh', 'ay'], the: ['thee', 'duh', 'da', 'tha'],
    to: ['two', 'too', '2'], two: ['to', 'too', '2'], too: ['to', 'two'], for: ['four', 'fore', '4'], four: ['for', '4'],
    of: ['ov', 'uv'], in: ['inn'], it: ['itt'], one: ['won', '1'], eight: ['ate', '8'],
    no: ['know'], know: ['no'], see: ['sea', 'c'], you: ['u', 'ewe'], why: ['y'], by: ['buy', 'bye'], buy: ['by', 'bye'],
    so: ['sew'], new: ['knew'], would: ['wood'], there: ['their', "they're"], hour: ['our'], week: ['weak'], meet: ['meat'],
    wait: ['weight'], right: ['write', 'rite'], write: ['right'], hear: ['here'], here: ['hear'], break: ['brake'],
    whole: ['hole'], where: ['wear'], wear: ['where'], which: ['witch'], piece: ['peace'], red: ['read'], road: ['rode'],
    sale: ['sail'], some: ['sum'], through: ['threw'], way: ['weigh'], not: ['knot'], or: ['oar'], die: ['dye']
  };
  const norm = t => t.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  function lev(a, b) {
    const d = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0]; d[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const t = d[j];
        d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = t;
      }
    }
    return d[b.length];
  }
  function judge(expected, heard) {
    const e = norm(expected), ok = new Set([e, ...(SOUNDS_LIKE[e] || [])]);
    let best = heard[0] || '', score = 0;
    for (const h of heard) {
      const n = norm(h), words = n.split(' ');
      // Совпало целиком; или короткая фраза (до 2 слов) содержит слово: «the water» для «water».
      // В длинной посторонней фразе («across the social») короткое «the» не засчитываем.
      const s = ok.has(n) || (words.length <= 2 && words.some(x => ok.has(x))) ? 1
        : 1 - lev(n, e) / Math.max(n.length, e.length, 1);
      if (s > score) { score = s; best = h; }
    }
    return { heard, best, verdict: score >= 0.999 ? 'ok' : score >= 0.6 ? 'close' : 'no' };
  }

  // Понятное сообщение вместо кода ошибки браузера
  function explain(code) {
    return {
      'audio-capture': 'Микрофон сейчас занят: телефон ещё не отпустил его после записи, или он занят звонком или другой вкладкой. Подождите пару секунд и нажмите ещё раз. Не помогло — обновите страницу.',
      'not-allowed': 'Нет разрешения на микрофон или выключена диктовка: Настройки → Основные → Клавиатура → «Включить диктовку». Затем обновите страницу.',
      'service-not-allowed': 'Распознавание речи выключено: Настройки → Основные → Клавиатура → «Включить диктовку».',
      'network': 'Нет связи с распознаванием речи (у Safari оно работает через интернет). Проверьте интернет и нажмите ещё раз.',
      'no-speech': 'Ничего не услышал. Нажмите и скажите слово громче, ближе к микрофону.',
      'aborted': 'Распознавание прервано. Нажмите ещё раз.',
      'language-not-supported': 'Распознавание английского недоступно на этом устройстве.',
      'timeout': 'Не расслышал. Нажмите ещё раз и скажите слово сразу после нажатия.'
    }[code] || 'Не получилось (' + code + '). Нажмите ещё раз; не помогло — обновите страницу.';
  }

  return { available, mics, setMic, getMic, record, recognize, judge, release, stopAll, explain, inputLabel, isHeadset };
})();
