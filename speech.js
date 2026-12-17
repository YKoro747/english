// Запись голоса и распознавание речи — отдельная часть тренажёра.
// Окончательное устройство решим после проверки пробной страницы на iPhone;
// остальная страница пользуется только Speech.available(), Speech.record(), Speech.recognize(), Speech.mics().
const Speech = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const md = navigator.mediaDevices;
  const MIC_KEY = 'ngsl-trainer-mic';
  let micId = '';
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
    try {
      s = await md.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
    } catch (e) {
      if (micId && e.name === 'OverconstrainedError') { setMic(''); s = await md.getUserMedia({ audio: true }); }
      else throw e;
    }
    const label = s.getAudioTracks()[0]?.label || '';
    const mt = ['audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    const r = new MediaRecorder(s, mt ? { mimeType: mt } : {});
    const parts = [];
    let timer;
    const done = new Promise(res => {
      r.ondataavailable = e => e.data.size && parts.push(e.data);
      r.onstop = () => {
        clearTimeout(timer);
        s.getTracks().forEach(t => t.stop());
        res({ url: URL.createObjectURL(new Blob(parts, { type: r.mimeType })), label });
      };
    });
    r.start();
    timer = setTimeout(() => r.state !== 'inactive' && r.stop(), maxMs);
    return { stop: () => r.state !== 'inactive' && r.stop(), done };
  }

  // Распознавание: что услышал компьютер и насколько это близко к ожидаемому.
  // Возвращает {heard:[варианты], verdict:'ok'|'close'|'no', best}
  function recognize(expected) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject(new Error('no-recognition'));
      const r = new SR();
      r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 5; r.continuous = false;
      let got = null;
      r.onresult = e => {
        const res = e.results[0], heard = [];
        for (let i = 0; i < res.length; i++) heard.push(res[i].transcript.trim());
        got = judge(expected, heard);
      };
      r.onerror = e => { if (!got) reject(new Error(e.error || 'error')); };
      r.onend = () => got ? resolve(got) : reject(new Error('no-speech'));
      try { r.start(); } catch (e) { reject(e); }
    });
  }

  const norm = t => t.toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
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
    const e = norm(expected);
    let best = heard[0] || '', score = 0;
    for (const h of heard) {
      const n = norm(h);
      // Слово целиком внутри услышанного («the water» для «water») — тоже засчитываем
      const s = n === e || n.split(' ').includes(e) ? 1 : 1 - lev(n, e) / Math.max(n.length, e.length, 1);
      if (s > score) { score = s; best = h; }
    }
    return { heard, best, verdict: score >= 0.999 ? 'ok' : score >= 0.6 ? 'close' : 'no' };
  }

  return { available, mics, setMic, getMic, record, recognize, judge };
})();
