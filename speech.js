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
    audioMode('playback');
  }

  // Звуковой режим iPhone (Safari iOS 17+, navigator.audioSession). Пока открыт микрофон, iOS включает
  // «разговорный» режим, и звук идёт в тихий верхний динамик. Поэтому: на время записи и распознавания —
  // 'play-and-record', сразу после — 'playback' (громкий динамик). Без поддержки — ничего не делаем.
  function audioMode(type) {
    try { const a = navigator.audioSession; if (a && a.type !== type) a.type = type; } catch (e) {}
  }
  try { micId = localStorage.getItem(MIC_KEY) || ''; } catch (e) {}

  const available = () => ({
    record: !!(window.isSecureContext && md?.getUserMedia && window.MediaRecorder),
    recognize: !!SR,
    standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  });

  // Список микрофонов (на iPhone он из одного пункта — система выбирает сама)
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
    audioMode('play-and-record');
    try {
      s = await md.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
    } catch (e) {
      if (micId && e.name === 'OverconstrainedError') {
        setMic('');
        try { s = await md.getUserMedia({ audio: true }); } catch (e2) { audioMode('playback'); throw e2; }
      } else { audioMode('playback'); throw e; }
    }
    streams.add(s);
    const free = () => { s.getTracks().forEach(t => t.stop()); streams.delete(s); audioMode('playback'); };
    const label = s.getAudioTracks()[0]?.label || '';
    const mt = ['audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    let r;
    try { r = new MediaRecorder(s, mt ? { mimeType: mt } : {}); } catch (e) { free(); throw e; }
    recorder = r;
    const parts = [];
    let timer, guard;
    const done = new Promise((res, rej) => {
      r.ondataavailable = e => e.data.size && parts.push(e.data);
      r.onstop = () => {
        clearTimeout(timer); clearTimeout(guard); free();
        if (recorder === r) recorder = null;
        res({ url: URL.createObjectURL(new Blob(parts, { type: r.mimeType })), label });
      };
      r.onerror = e => { clearTimeout(timer); clearTimeout(guard); free(); if (recorder === r) recorder = null; rej(e.error || new Error('record-error')); };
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
  function recognize(expected) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject(new Error('no-recognition'));
      release();                          // запись и её поток — отпустить до распознавания
      if (recog) { try { recog.abort(); } catch (e) {} }
      audioMode('play-and-record');
      const r = recog = new SR();             // новый распознаватель на каждое нажатие
      r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 5; r.continuous = false;
      let got = null;
      // Всё закончилось: отцепить обработчики и ссылку, чтобы Safari отпустил микрофон, вернуть громкий звук
      const done = () => {
        r.onresult = r.onerror = r.onend = null;
        if (recog === r) recog = null;
        audioMode('playback');
      };
      r.onresult = e => {
        const res = e.results[0];
        if (!res || res.isFinal === false) return;
        const heard = [];
        for (let i = 0; i < res.length; i++) heard.push(res[i].transcript.trim());
        got = judge(expected, heard);
        // Окончательный результат получен — сразу закончить слушать (stop, не abort):
        // иначе iPhone может держать микрофон (красный значок) и тихий «разговорный» режим.
        try { r.stop(); } catch (e) {}
      };
      // Ошибка без результата — ответить сразу, как в рабочей версии (не ждать конца, он может не прийти)
      r.onerror = e => { if (!got) { try { r.stop(); } catch (x) {} done(); reject(new Error(e.error || 'error')); } };
      r.onend = () => {
        done();
        got ? resolve(got) : reject(new Error('no-speech'));
      };
      try { r.start(); } catch (e) { done(); reject(e); }
    });
  }

  // Созвучия: короткие слова распознаватель часто пишет иначе («be» → «bee», «B»).
  // Любой вариант, совпавший со словом или его созвучием, — «Верно». Только сравнение текста, без звука.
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
      // Совпало целиком (или созвучие); или короткая фраза (до 2 слов) содержит слово: «the water» для «water».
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
      'language-not-supported': 'Распознавание английского недоступно на этом устройстве.'
    }[code] || 'Не получилось (' + code + '). Нажмите ещё раз; не помогло — обновите страницу.';
  }

  return { available, mics, setMic, getMic, record, recognize, judge, release, stopAll, explain };
})();
