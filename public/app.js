// تخمين الاسم من الإيموجي — الواجهة (حكم ولاعب)
const VERSION = '1.1.0';
const $ = (id) => document.getElementById(id);
const LEVEL = { medium: 'متوسط', hard: 'صعب', mixed: 'مخلوط' };

// ---------- التخزين ----------
// sessionStorage أولًا (عشان تابين في نفس المتصفح ما يدخلوش في بعض)، و localStorage احتياطي لو المتصفح اتقفل
const store = {
  get(k) {
    try { return JSON.parse(sessionStorage.getItem(k) ?? localStorage.getItem(k)); } catch { return null; }
  },
  set(k, v) {
    const s = JSON.stringify(v);
    try { sessionStorage.setItem(k, s); localStorage.setItem(k, s); } catch {}
  },
  del(k) {
    try { sessionStorage.removeItem(k); localStorage.removeItem(k); } catch {}
  },
};

let ws = null;
let wsOpen = false;
let retry = 0;
let S = null;            // آخر حالة من السيرفر
let role = null;         // 'host' | 'player'
let sess = { host: store.get('eg.host'), player: store.get('eg.player') };
let offset = 0;          // ساعة السيرفر − ساعة الجهاز
let bestRtt = Infinity;
let lastQKey = null;
let lastPhase = null;
let pingTimer = null;
let reconnectTimer = null;
let tick = null;
let audio = null;

// ---------- أدوات ----------
function toast(text, ms = 2200) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('on'), ms);
}
function show(view) {
  for (const v of ['v-home', 'v-host', 'v-player', 'v-msg']) $(v).hidden = v !== view;
  window.scrollTo({ top: 0 });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function serverNow() { return Date.now() + offset; }
function beep(freq = 660, dur = 0.12, vol = 0.15) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(vol, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + dur);
  } catch {}
}
function buzz(p) { try { navigator.vibrate?.(p); } catch {} }
function inviteUrl(code) { return `${location.origin}/?code=${code}`; }
function confetti() {
  const box = document.createElement('div');
  box.className = 'confetti';
  const set = ['🎉', '⭐', '🏆', '✨', '🥳'];
  for (let i = 0; i < 28; i++) {
    const e = document.createElement('i');
    e.textContent = set[i % set.length];
    e.style.left = Math.random() * 100 + 'vw';
    e.style.animationDuration = 2 + Math.random() * 2 + 's';
    e.style.animationDelay = Math.random() * 0.6 + 's';
    box.appendChild(e);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 5000);
}
function msgView(title, text, emoji = '😕') {
  $('m-emoji').textContent = emoji;
  $('m-title').textContent = title;
  $('m-text').textContent = text || '';
  role = null;
  S = null;
  show('v-msg');
}

// ---------- الاتصال ----------
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    wsOpen = true;
    retry = 0;
    $('net').hidden = true;
    bestRtt = Infinity;
    for (let i = 0; i < 4; i++) setTimeout(ping, i * 250);
    clearInterval(pingTimer);
    pingTimer = setInterval(ping, 15000);
    resume();
  };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    onMsg(m);
  };
  ws.onclose = () => {
    wsOpen = false;
    clearInterval(pingTimer);
    if (role) $('net').hidden = false;
    setJoinBusy(false);
    const wait = Math.min(1000 * 2 ** retry, 8000);
    retry++;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, wait);
  };
  ws.onerror = () => {};
}
function sendMsg(m) {
  if (wsOpen && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; }
  toast('مفيش اتصال دلوقتي… استنى ثانية');
  return false;
}
function ping() {
  if (wsOpen) ws.send(JSON.stringify({ t: 'ping', c: Date.now() }));
}
// يرجّع الجلسة بعد أي انقطاع
function resume() {
  if (role === 'host' && sess.host) return sendMsg({ t: 'host_resume', ...sess.host });
  if (role === 'player' && sess.player) return sendMsg({ t: 'join', ...sess.player });
  if (!role) {
    // أول فتح للصفحة: نرجع تلقائي بس لجلسة التاب ده (بعد ريفرش مثلًا).
    // لو المتصفح اتقفل، الاسم والكود بيتملوا لوحدهم ولما يدوس «ادخل» بيرجع بنفس النقاط
    const tabSess = (k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } };
    const qCode = new URLSearchParams(location.search).get('code')?.toUpperCase();
    sess.host = tabSess('eg.host');
    sess.player = tabSess('eg.player');
    // رابط الدعوة (?code=) دايمًا بيفتح كلاعب، حتى لو الجهاز ده عليه جلسة حكم
    if (sess.host && !qCode) { role = 'host'; return sendMsg({ t: 'host_resume', ...sess.host }); }
    if (sess.player && (!qCode || qCode === sess.player.code)) { role = 'player'; return sendMsg({ t: 'join', ...sess.player }); }
  }
}

function onMsg(m) {
  switch (m.t) {
    case 'pong': {
      const now = Date.now();
      const rtt = now - m.c;
      if (rtt < bestRtt) { bestRtt = rtt; offset = m.s - (m.c + rtt / 2); }
      return;
    }
    case 'created':
      role = 'host';
      sess.host = { code: m.code, token: m.token };
      store.set('eg.host', sess.host);
      sess.player = null; store.del('eg.player');
      history.replaceState(null, '', '/');
      return;
    case 'joined':
      role = 'player';
      sess.player = { code: m.code, token: m.token, name: m.name };
      store.set('eg.player', sess.player);
      sess.host = null; store.del('eg.host');
      setJoinBusy(false);
      history.replaceState(null, '', '/');
      return;
    case 'state':
      S = m;
      role = m.role;
      return render();
    case 'answered':
      buzz(30);
      return;
    case 'error':
      return onError(m);
    case 'closed':
      if (m.reason !== 'host_elsewhere' && m.reason !== 'elsewhere') {
        if (role === 'host') { sess.host = null; store.del('eg.host'); }
        if (role === 'player') { sess.player = null; store.del('eg.player'); }
      }
      return msgView(
        { kicked: 'اتطلعت من الروم', host_left: 'الحكم غادر', closed: 'الروم اتقفلت', no_room: 'الروم مش موجودة', idle: 'الروم انتهت' }[m.reason] || 'خلصنا',
        m.msg,
        { kicked: '🚪', host_left: '👋', closed: '🔒', idle: '💤' }[m.reason] || '😕',
      );
  }
}

function onError(m) {
  setJoinBusy(false);
  // أخطاء الدخول بتظهر تحت الفورم
  if (['bad_code', 'no_room', 'bad_name', 'name_taken', 'room_full', 'kicked'].includes(m.code)) {
    if (role === 'player' && S) return toast(m.msg);
    // جلسة قديمة مش صالحة
    if (sess.player && (m.code === 'no_room' || m.code === 'kicked')) { sess.player = null; store.del('eg.player'); }
    role = null;
    show('v-home');
    const e = $('join-err');
    e.textContent = m.msg;
    e.hidden = false;
    return;
  }
  if (m.code === 'not_host' && !S) {
    sess.host = null; store.del('eg.host'); role = null;
    return msgView('مش قادر ترجع كحكم', m.msg);
  }
  toast(m.msg);
}

// ---------- الرئيسية ----------
function setJoinBusy(b) {
  $('b-join').disabled = b;
  $('b-join').textContent = b ? 'بندخلك…' : 'ادخل الروم';
  $('b-create').disabled = b;
}

$('f-join').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('in-name').value.trim();
  const code = $('in-code').value.trim().toUpperCase();
  const err = $('join-err');
  err.hidden = true;
  if (name.length < 2) { err.textContent = 'اكتب اسمك (حرفين على الأقل)'; err.hidden = false; return $('in-name').focus(); }
  if (!/^[A-Z0-9]{6}$/.test(code)) { err.textContent = 'الكود لازم يكون 6 حروف/أرقام'; err.hidden = false; return $('in-code').focus(); }
  store.set('eg.name', name);
  // نفس الجهاز ونفس الروم ونفس الاسم؟ نرجع بنفس النقاط
  const saved = sess.player || store.get('eg.player');
  const old = saved && saved.code === code && saved.name === name ? saved.token : undefined;
  role = 'player';
  sess.player = { code, name, token: old };
  setJoinBusy(true);
  if (!sendMsg({ t: 'join', code, name, token: old })) setJoinBusy(false);
});
$('in-code').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
});
$('b-create').addEventListener('click', () => {
  role = 'host';
  sess.host = null;
  sendMsg({ t: 'create' });
});
$('m-home').addEventListener('click', () => { show('v-home'); renderRehost(); });
// لو الحكم قفل المتصفح بالغلط يقدر يرجع لروم من الرئيسية
function renderRehost() {
  const h = store.get('eg.host');
  $('b-rehost').hidden = !h;
  if (h) $('b-rehost').textContent = `👑 ارجع لرومك ${h.code} كحكم`;
}
$('b-rehost').addEventListener('click', () => {
  const h = store.get('eg.host');
  if (!h) return;
  role = 'host';
  sess.host = h;
  sendMsg({ t: 'host_resume', ...h });
});

// ---------- الحكم ----------
const settings = { section: 'emoji', level: 'mixed', count: 10, timer: 0, ...store.get('eg.settings') };
const SECTION = { emoji: 'إيموجي', movies: 'أفلام ومسلسلات', football: 'كورة', mixed: 'كل الأقسام' };
for (const seg of document.querySelectorAll('.seg')) {
  const name = seg.dataset.name;
  const mark = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(settings[name])));
  mark();
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const v = b.dataset.v;
    settings[name] = name === 'level' || name === 'section' || v === 'all' ? v : Number(v);
    store.set('eg.settings', settings);
    mark();
    renderPoolInfo();
  });
}

function myQuestions() { return store.get('eg.custom') || []; }
function renderPoolInfo() {
  if (!S || S.role !== 'host') return;
  const secs = settings.section === 'mixed' ? Object.keys(S.bank) : [settings.section];
  const lvls = settings.level === 'mixed' ? ['medium', 'hard'] : [settings.level];
  let total = 0;
  for (const s of secs) for (const l of lvls) total += S.bank[s]?.[l] || 0;
  total += myQuestions().filter((q) => secs.includes(q.section || 'emoji') && lvls.includes(q.level)).length;
  const count = settings.count === 'all' ? total : Math.min(settings.count, total);
  $('h-poolinfo').textContent = `${count} سؤال من ${total} سؤال متاح (${SECTION[settings.section]} · ${LEVEL[settings.level]})`;
  $('h-start').disabled = total === 0;
}

$('h-start').addEventListener('click', () => {
  if (!S.players.length) return toast('استنى لحد ما لاعب واحد على الأقل يدخل');
  sendMsg({ t: 'start_game', ...settings, custom: myQuestions() });
});
$('h-show').addEventListener('click', () => sendMsg({ t: 'show' }));
$('h-skip').addEventListener('click', () => sendMsg({ t: 'skip' }));
$('h-reveal').addEventListener('click', () => sendMsg({ t: 'reveal' }));
$('h-next').addEventListener('click', () => sendMsg({ t: 'next' }));
$('h-end').addEventListener('click', () => {
  if (confirm('تنهي اللعبة دلوقتي وتظهر الفائز؟')) sendMsg({ t: 'end_game' });
});
$('h-close').addEventListener('click', () => {
  if (confirm('تقفل الروم؟ كل اللاعبين هيخرجوا.')) sendMsg({ t: 'close_room' });
});
$('h-results').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pid]');
  if (b) sendMsg({ t: 'mark', pid: b.dataset.pid, ok: b.dataset.ok === '1' });
});
$('h-players').addEventListener('click', (e) => {
  const b = e.target.closest('button.kick');
  if (b && confirm(`تطلع ${b.dataset.name} من الروم؟`)) sendMsg({ t: 'kick', pid: b.dataset.pid });
});
$('h-final').addEventListener('click', (e) => {
  if (e.target.closest('#h-again')) sendMsg({ t: 'to_lobby' });
});

async function copy(text, ok) {
  try { await navigator.clipboard.writeText(text); toast(ok); }
  catch { prompt('انسخ من هنا:', text); }
}
$('h-codebtn').addEventListener('click', () => copy(S.code, 'الكود اتنسخ'));
$('h-copy').addEventListener('click', () => copy(inviteUrl(S.code), 'رابط الدعوة اتنسخ'));
$('h-share').addEventListener('click', async () => {
  const url = inviteUrl(S.code);
  const text = `تعالى العب معانا «خمّن من الإيموجي» 🎬🤔\nكود الروم: ${S.code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'خمّن من الإيموجي', text, url }); } catch {}
  } else copy(`${text}\n${url}`, 'الدعوة اتنسخت، ابعتها للاعبين');
});
$('h-qr').addEventListener('click', async () => {
  const box = $('h-qrbox');
  box.hidden = !box.hidden;
  $('h-qr').setAttribute('aria-expanded', String(!box.hidden));
  if (box.hidden) return;
  try {
    if (!window.QRCode) {
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
        s.onload = res; s.onerror = rej;
        document.head.appendChild(s);
      });
    }
    $('h-qrcode').innerHTML = '';
    new window.QRCode($('h-qrcode'), { text: inviteUrl(S.code), width: 200, height: 200 });
  } catch {
    $('h-qrcode').textContent = 'الـ QR مش متاح دلوقتي، استخدم الرابط أو الكود';
  }
});

// أسئلة الحكم الخاصة
function renderMyQuestions() {
  const list = myQuestions();
  $('h-mycount').textContent = list.length;
  $('q-list').innerHTML = list.map((q, i) => {
    const sec = q.section || 'emoji';
    const prompt = sec === 'emoji' ? `<span class="e">${esc(q.emoji)}</span>` : '';
    const label = sec === 'emoji' ? esc(q.category) : `${SECTION[sec]}: ${esc(q.emoji)}`;
    return `<li>${prompt}<span class="a">${esc(q.answer)} <span class="muted small">· ${label} · ${LEVEL[q.level]}</span></span>
    <button class="kick" type="button" data-i="${i}">مسح</button></li>`;
  }).join('');
  renderPoolInfo();
}
// شكل فورم السؤال حسب القسم: إيموجي ولا سؤال مكتوب
function syncQForm() {
  const isEmoji = $('q-sec').value === 'emoji';
  $('q-emoji-lbl').textContent = isEmoji ? 'الإيموجي' : 'السؤال';
  $('q-emoji').maxLength = isEmoji ? 40 : 200;
  $('q-emoji').placeholder = isEmoji ? '🐘🔵' : ($('q-sec').value === 'football' ? 'مين كسب كأس العالم 2010؟' : 'مين بطل فيلم «الناظر»؟');
  $('q-answer').placeholder = isEmoji ? 'الفيل الأزرق' : ($('q-sec').value === 'football' ? 'إسبانيا' : 'علاء ولي الدين');
  $('q-cat-wrap').hidden = !isEmoji;
}
$('q-sec').addEventListener('change', syncQForm);
$('f-q').addEventListener('submit', (e) => {
  e.preventDefault();
  const emoji = $('q-emoji').value.trim();
  const answer = $('q-answer').value.trim();
  const section = $('q-sec').value;
  if (!emoji || !answer) return toast(section === 'emoji' ? 'اكتب الإيموجي والإجابة' : 'اكتب السؤال والإجابة');
  const list = myQuestions();
  if (list.length >= 200) return toast('وصلت للحد الأقصى (200 سؤال)');
  list.push({
    section, emoji, answer,
    alts: $('q-alts').value.split(/[،,]/).map((s) => s.trim()).filter(Boolean),
    category: section === 'emoji' ? $('q-cat').value : SECTION[section], level: $('q-lvl').value,
  });
  store.set('eg.custom', list);
  e.target.reset();
  $('q-sec').value = section; // نفضل على نفس القسم عشان لو هيضيف كذا سؤال ورا بعض
  syncQForm();
  renderMyQuestions();
  toast('السؤال اتضاف ✅');
});
$('q-list').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  const list = myQuestions();
  list.splice(Number(b.dataset.i), 1);
  store.set('eg.custom', list);
  renderMyQuestions();
});

function playersList(list, { host = false, meId = null } = {}) {
  let rank = 0, prev = null;
  return list.map((p, i) => {
    if (p.score !== prev) { rank = i + 1; prev = p.score; }
    return `<li class="${p.id === meId ? 'me' : ''}">
      <span class="rk">${rank}</span>
      <span class="dot ${p.online ? '' : 'off'}" title="${p.online ? 'متصل' : 'مش متصل'}"></span>
      <span class="nm">${esc(p.name)}${p.id === meId ? ' (إنت)' : ''}</span>
      ${p.waiting ? '<span class="pill">السؤال الجاي</span>' : ''}
      <span class="sc">${p.score}</span>
      ${host ? `<button class="kick" type="button" data-pid="${p.id}" data-name="${esc(p.name)}">طرد</button>` : ''}
    </li>`;
  }).join('');
}

function finalHtml(final, meId) {
  const top = final[0];
  const winners = final.filter((p) => p.rank === 1 && p.score > 0);
  let title;
  if (!top || !winners.length) title = 'محدش جمع نقط المرة دي 😅';
  else if (winners.length === 1) title = `الفائز: ${esc(winners[0].name)}`;
  else title = `تعادل! ${winners.map((w) => esc(w.name)).join(' و ')}`;
  const meWon = meId && winners.some((w) => w.id === meId);
  return `<div class="crown">🏆</div>
    <h2>${title}</h2>
    ${winners.length ? `<p class="muted">${winners[0].score} نقطة</p>` : ''}
    ${meWon ? '<p class="verdict ok">مبروك! إنت الكسبان 🎉</p>' : ''}
    <ul class="players">${playersList(final, { meId })}</ul>`;
}

function renderHost() {
  show('v-host');
  $('h-code').textContent = S.code;
  $('h-count').textContent = S.players.length;
  $('h-players').innerHTML = playersList(S.players, { host: true });
  $('h-noplayers').hidden = S.players.length > 0;
  $('h-hostwarn').hidden = true;

  const ph = S.phase;
  const inGame = ph === 'ready' || ph === 'question' || ph === 'reveal';
  $('h-setup').hidden = !(ph === 'lobby');
  $('h-final').hidden = ph !== 'final';
  $('h-play').hidden = !inGame;
  renderPoolInfo();

  if (ph === 'final') {
    $('h-final').innerHTML = finalHtml(S.final) +
      '<button id="h-again" class="btn primary big" type="button">🔁 جولة جديدة</button>';
    if (lastPhase !== 'final') { confetti(); beep(880, 0.3); }
  }

  if (inGame) {
    const g = S.game;
    const q = g.q;
    $('h-prog').textContent = `سؤال ${g.index + 1} من ${g.total}`;
    $('h-pbar').style.width = `${((g.index + (ph === 'reveal' ? 1 : 0)) / g.total) * 100}%`;
    $('h-cat').textContent = q.category + (q.custom ? ' · من أسئلتك' : '');
    $('h-lvl').textContent = `${LEVEL[q.level]} · ${q.points} نقطة`;
    $('h-lvl').className = `tag ${q.level}`;
    $('h-emoji').textContent = q.emoji;
    $('h-emoji').classList.toggle('qtext', (q.section || 'emoji') !== 'emoji');
    $('h-answer').textContent = q.answer;
    $('h-alts').textContent = q.alts?.length ? `مقبول كمان: ${q.alts.join('، ')}` : '';

    $('h-show').hidden = ph !== 'ready';
    $('h-skip').hidden = ph !== 'ready';
    $('h-reveal').hidden = ph !== 'question';
    $('h-next').hidden = ph !== 'reveal';
    $('h-next').textContent = g.index + 1 >= g.total ? '🏆 النتيجة النهائية' : 'السؤال التالي ⬅';

    const status = {
      ready: 'السؤال ده لسه مخفي عن اللاعبين. اقراه وبعدين اظهره.',
      question: `جاوب ${g.answered} من ${g.eligible}` + (g.answered >= g.eligible && g.eligible ? ' — الكل جاوب ✅' : ''),
      reveal: 'الإجابة ظاهرة عند الكل',
    }[ph];
    $('h-status').textContent = status;
    $('h-answered').textContent = ph === 'ready' ? '' : `(${g.answered}/${g.eligible})`;

    $('h-results').innerHTML = ph === 'ready'
      ? '<li class="muted">الإجابات هتظهر هنا لحظة بلحظة بعد ما تظهر السؤال.</li>'
      : g.results.map((r) => {
        if (r.waiting) {
          return `<li><div class="who">${esc(r.name)} <span class="pill">دخل متأخر، يلحق السؤال الجاي</span></div></li>`;
        }
        const cls = r.ok ? 'ok' : r.text != null ? 'no' : '';
        const txt = r.text != null
          ? `كتب: <b>${esc(r.text)}</b> ${r.auto ? '✅' : '❌'} <span class="small">· ${(r.ms / 1000).toFixed(1)}ث</span>`
          : 'لسه ما كتبش';
        return `<li class="${cls}">
          <div class="who"><span class="dot ${r.online ? '' : 'off'}"></span>${esc(r.name)}${r.manual ? ' <span class="pill">بقرار الحكم</span>' : ''}</div>
          <div class="txt">${txt}</div>
          <div class="acts">
            <button class="mark yes ${r.ok ? 'on' : ''}" type="button" data-pid="${r.pid}" data-ok="1" aria-label="ادّي ${esc(r.name)} النقطة">✓</button>
            <button class="mark no ${!r.ok && (r.text != null || r.manual) ? 'on' : ''}" type="button" data-pid="${r.pid}" data-ok="0" aria-label="شيل النقطة من ${esc(r.name)}">✗</button>
          </div>
        </li>`;
      }).join('') || '<li class="muted">مفيش لاعبين.</li>';

    timerLoop($('h-timer'), g);
  }
}

// ---------- اللاعب ----------
$('f-ans').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('p-input').value.trim();
  if (!text) return toast('اكتب إجابة الأول');
  const g = S?.game;
  const ms = g?.showAt ? Math.max(0, serverNow() - g.showAt) : undefined;
  if (sendMsg({ t: 'answer', text, ms })) {
    $('p-send').disabled = true;
    $('p-input').disabled = true;
  }
});
$('p-leave').addEventListener('click', () => {
  if (!confirm('تخرج من الروم؟ نقطك هتضيع.')) return;
  sendMsg({ t: 'leave' });
  sess.player = null; store.del('eg.player');
  role = null; S = null;
  show('v-home');
});

function waitScreen(emoji, title, sub = '') {
  $('p-wait').hidden = false;
  $('p-q').hidden = true;
  $('p-final').hidden = true;
  $('p-wait-emoji').textContent = emoji;
  $('p-wait-title').textContent = title;
  $('p-wait-sub').textContent = sub;
}

function renderPlayer() {
  show('v-player');
  const me = S.me;
  $('p-name').textContent = me.name;
  $('p-code').textContent = S.code;
  const scoreEl = $('p-score');
  if (scoreEl.textContent !== String(me.score)) {
    if (Number(me.score) > Number(scoreEl.textContent)) {
      scoreEl.parentElement.classList.remove('bump');
      void scoreEl.offsetWidth;
      scoreEl.parentElement.classList.add('bump');
    }
    scoreEl.textContent = me.score;
  }
  $('p-board').innerHTML = playersList(S.board, { meId: me.id });
  $('p-hostwarn').hidden = S.hostOnline;
  $('in-name').value = me.name;

  const ph = S.phase;
  const g = S.game;
  if (ph === 'lobby') return waitScreen('⏳', 'مستنيين الحكم يبدأ اللعبة', `${S.board.length} لاعب في الروم`);
  if (ph === 'final') {
    $('p-wait').hidden = true;
    $('p-q').hidden = true;
    $('p-final').hidden = false;
    $('p-final').innerHTML = finalHtml(S.final, me.id) + '<p class="muted small">الحكم ممكن يبدأ جولة جديدة في نفس الروم.</p>';
    if (lastPhase !== 'final') { confetti(); beep(880, 0.3); }
    return;
  }
  if (me.waiting) return waitScreen('🙌', 'دخلت والسؤال شغال', 'استنى السؤال الجاي وهتلعب معانا');
  if (ph === 'ready') {
    return waitScreen('👀', 'استعدوا… الحكم هيظهر السؤال', `سؤال ${g.index + 1} من ${g.total}`);
  }

  // question / reveal
  const q = g.q;
  const key = `${S.code}:${g.index}:${q.emoji}`;
  const fresh = key !== lastQKey;
  lastQKey = key;
  $('p-wait').hidden = true;
  $('p-final').hidden = true;
  $('p-q').hidden = false;
  $('p-prog').textContent = `سؤال ${g.index + 1} من ${g.total}`;
  $('p-cat').textContent = q.category;
  $('p-lvl').textContent = `${LEVEL[q.level]} · ${q.points} نقطة`;
  $('p-lvl').className = `tag ${q.level}`;

  const emojiEl = $('p-emoji');
  emojiEl.classList.toggle('qtext', (q.section || 'emoji') !== 'emoji');
  if (fresh) {
    $('p-input').value = '';
    // كل الأجهزة تظهر السؤال في نفس اللحظة حسب ساعة السيرفر
    const delay = Math.max(0, g.showAt - serverNow());
    emojiEl.textContent = '❓❓❓';
    emojiEl.classList.add('hidden-q');
    emojiEl.classList.remove('pop');
    clearTimeout(renderPlayer.showT);
    renderPlayer.showT = setTimeout(() => {
      emojiEl.textContent = q.emoji;
      emojiEl.classList.remove('hidden-q');
      void emojiEl.offsetWidth;
      emojiEl.classList.add('pop');
      if (ph === 'question') {
        beep(740, 0.15); buzz(60);
        if (!S.game.mine) setTimeout(() => $('p-input').focus({ preventScroll: true }), 50);
      }
    }, ph === 'question' ? delay : 0);
  } else if (!emojiEl.classList.contains('hidden-q')) {
    emojiEl.textContent = q.emoji;
  }

  const timeUp = g.endsAt && serverNow() > g.endsAt;
  if (ph === 'question') {
    $('p-reveal').hidden = true;
    if (g.mine) {
      $('f-ans').hidden = true;
      $('p-sent').hidden = false;
      $('p-sent').innerHTML = `إجابتك اتسجلت: <b>${esc(g.mine.text)}</b><br><span class="muted small">مستنيين الحكم يكشف الإجابة…</span>`;
    } else {
      $('f-ans').hidden = false;
      $('p-sent').hidden = true;
      $('p-send').disabled = !!timeUp;
      $('p-input').disabled = !!timeUp;
      $('p-send').textContent = timeUp ? 'الوقت خلص ⏰' : 'ابعت الإجابة';
    }
    timerLoop($('p-timer'), g, () => {
      if (!S?.game?.mine && S?.phase === 'question') {
        $('p-send').disabled = true; $('p-input').disabled = true; $('p-send').textContent = 'الوقت خلص ⏰';
      }
    });
  } else {
    clearInterval(tick);
    $('p-timer').hidden = true;
    $('f-ans').hidden = true;
    $('p-sent').hidden = true;
    const r = $('p-reveal');
    r.hidden = false;
    const mine = g.mine || {};
    const verdict = mine.ok
      ? `<span class="verdict ok">${mine.manual ? 'الحكم ادّاك النقطة' : 'صح'} 🎉 +${mine.pts}</span>`
      : mine.text ? `<span class="verdict no">إجابتك «${esc(mine.text)}» مش صح</span>`
        : '<span class="verdict no">ما جاوبتش المرة دي</span>';
    const who = g.winners?.length ? `جاوب صح: ${g.winners.map(esc).join('، ')}` : 'محدش جاوب صح';
    r.innerHTML = `<span class="muted">الإجابة</span><div class="ans">${esc(g.answer)}</div>${verdict}<p class="muted small">${who}</p>`;
    if (lastPhase !== 'reveal') {
      if (mine.ok) { beep(880, 0.12); setTimeout(() => beep(1175, 0.2), 120); buzz([40, 60, 40]); }
      else beep(300, 0.25);
    }
  }
}

function timerLoop(el, g, onEnd) {
  clearInterval(tick);
  if (!g.endsAt || S.phase !== 'question') { el.hidden = true; return; }
  el.hidden = false;
  const bar = el.querySelector('i');
  const total = g.endsAt - g.showAt;
  let ended = false;
  const step = () => {
    const left = g.endsAt - serverNow();
    const frac = Math.max(0, Math.min(1, left / total));
    bar.style.transform = `scaleX(${frac})`;
    el.classList.toggle('low', left < 5000);
    if (left <= 0 && !ended) { ended = true; onEnd?.(); }
  };
  step();
  tick = setInterval(step, 100);
}

function render() {
  if (!S) return;
  if (S.role === 'host') renderHost();
  else renderPlayer();
  lastPhase = S.phase;
}

// ---------- البداية ----------
$('ver').textContent = VERSION;
renderMyQuestions();
renderRehost();
{
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  if (code) $('in-code').value = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  $('in-name').value = store.get('eg.name') || '';
  if (code && !$('in-name').value) setTimeout(() => $('in-name').focus(), 100);
}
// الشاشة تفضل منورة طول اللعب
async function wake() {
  try { if (role && document.visibilityState === 'visible') await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  wake();
  // لما الموبايل يرجع من الخلفية نتأكد إن الاتصال شغال
  if (document.visibilityState === 'visible' && ws && ws.readyState > 1) { clearTimeout(reconnectTimer); retry = 0; connect(); }
});
document.addEventListener('click', wake, { once: true });
connect();
