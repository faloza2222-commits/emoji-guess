// تخمين الاسم من الإيموجي — منطق اللعبة (مشترك بين سيرفر Node و Cloudflare Worker)
// السوكيت المطلوب: send(text)، readyState (1 = مفتوح)، وخاصية ctx
import { QUESTIONS, POINTS, CATEGORIES, SECTIONS } from './questions.mjs';
import { isCorrect } from './normalize.mjs';

export const VERSION = '1.1.0';

// عدد الأسئلة في كل قسم ومستوى (بيظهر للحكم في الإعدادات)
const BANK = {};
for (const s of Object.keys(SECTIONS)) {
  BANK[s] = {
    medium: QUESTIONS.filter((q) => q.section === s && q.level === 'medium').length,
    hard: QUESTIONS.filter((q) => q.section === s && q.level === 'hard').length,
  };
}

const MAX_PLAYERS = 40;
const SHOW_LEAD_MS = 700;              // السؤال يظهر عند الكل في لحظة واحدة بعد 0.7 ثانية
const ANSWER_GRACE_MS = 1500;          // سماحية تأخير الشبكة بعد انتهاء المؤقت
const HOST_GRACE_MS = 10 * 60 * 1000;  // الروم تستنى الحكم 10 دقايق لو فصل
const ROOM_IDLE_MS = 4 * 60 * 60 * 1000;
const ROOM_EMPTY_MS = 30 * 60 * 1000;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // من غير الحروف اللي بتتلخبط (O/0، I/1، L)

const rooms = new Map();

// ---------- أدوات ----------
function randomInt(n) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
}
function token() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newCode() {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < 6; j++) c += CODE_CHARS[randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function error(ws, code, msg) {
  send(ws, { t: 'error', code, msg });
}
function cleanText(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function normCode(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ---------- بناء الأسئلة ----------
function sanitizeCustom(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const q of list.slice(0, 200)) {
    const section = SECTIONS[q?.section] ? q.section : 'emoji';
    const emoji = cleanText(q?.emoji, section === 'emoji' ? 40 : 200);
    const answer = cleanText(q?.answer, 80);
    if (!emoji || !answer) continue;
    const alts = (Array.isArray(q.alts) ? q.alts : String(q.alts || '').split(/[،,]/))
      .map((a) => cleanText(a, 80)).filter(Boolean).slice(0, 10);
    const category = section !== 'emoji' ? SECTIONS[section]
      : CATEGORIES.includes(q.category) ? q.category : 'منوعات';
    const level = q.level === 'hard' ? 'hard' : 'medium';
    out.push({ id: 'c' + out.length + '_' + answer, section, emoji, answer, alts, category, level, custom: true });
  }
  return out;
}

function buildDeck(room, settings, custom) {
  const pool = [...QUESTIONS, ...custom].filter(
    (q) => (settings.level === 'mixed' || q.level === settings.level)
      && (settings.section === 'mixed' || q.section === settings.section),
  );
  // الأسئلة اللي اتسألت قبل كده في نفس الروم تيجي في الآخر
  const fresh = shuffle(pool.filter((q) => !room.used.has(q.id)));
  const old = shuffle(pool.filter((q) => room.used.has(q.id)));
  const all = [...fresh, ...old];
  return settings.count === 'all' ? all : all.slice(0, settings.count);
}

// ---------- الحالة اللي بتتبعت لكل طرف ----------
function board(room) {
  return [...room.players.values()]
    .map((p) => ({ id: p.id, name: p.name, score: p.score, online: p.online, waiting: p.waiting }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ar'));
}

function ranking(room) {
  const list = board(room);
  let rank = 0, prev = null;
  list.forEach((p, i) => {
    if (p.score !== prev) { rank = i + 1; prev = p.score; }
    p.rank = rank;
  });
  return list;
}

function qPublic(q) {
  return { emoji: q.emoji, section: q.section, category: q.category, level: q.level, points: POINTS[q.level] };
}

function hostState(room) {
  const g = room.game;
  const s = {
    t: 'state', role: 'host', v: VERSION, code: room.code, phase: room.phase,
    settings: room.settings, players: board(room), hostOnline: true,
    bank: BANK,
  };
  if (g && room.phase !== 'lobby') {
    const q = g.deck[g.index];
    s.game = {
      index: g.index, total: g.deck.length, showAt: g.showAt, endsAt: g.endsAt,
      q: q ? { ...qPublic(q), answer: q.answer, alts: q.alts, custom: !!q.custom } : null,
      results: [...room.players.values()].map((p) => {
        const r = g.res.get(p.id);
        return {
          pid: p.id, name: p.name, online: p.online, waiting: p.waiting,
          text: r?.text ?? null, ms: r?.ms ?? null, auto: r?.auto ?? null,
          ok: r ? r.ok : false, manual: !!r?.manual,
        };
      }).sort((a, b) => (a.ms ?? 1e12) - (b.ms ?? 1e12)),
      answered: [...g.res.values()].filter((r) => r.text != null).length,
      eligible: [...room.players.values()].filter((p) => !p.waiting).length,
    };
  }
  if (room.phase === 'final') s.final = ranking(room);
  return s;
}

function playerState(room, p) {
  const g = room.game;
  const s = {
    t: 'state', role: 'player', v: VERSION, code: room.code, phase: room.phase,
    hostOnline: room.hostOnline, me: { id: p.id, name: p.name, score: p.score, waiting: p.waiting },
    board: board(room),
  };
  if (g && room.phase !== 'lobby') {
    const q = g.deck[g.index];
    const r = g.res.get(p.id);
    s.game = { index: g.index, total: g.deck.length };
    if ((room.phase === 'question' || room.phase === 'reveal') && q && !p.waiting) {
      // الإيموجي بس — الإجابة الصحيحة ما بتتبعتش قبل الكشف
      s.game.q = qPublic(q);
      s.game.showAt = g.showAt;
      s.game.endsAt = g.endsAt;
      s.game.mine = r?.text != null ? { text: r.text } : null;
    }
    if (room.phase === 'reveal' && q && !p.waiting) {
      s.game.answer = q.answer;
      s.game.mine = { text: r?.text ?? null, ok: !!r?.ok, manual: !!r?.manual, pts: r?.ok ? POINTS[q.level] : 0 };
      s.game.winners = [...g.res.entries()].filter(([, x]) => x.ok)
        .map(([pid]) => room.players.get(pid)?.name).filter(Boolean);
    }
  }
  if (room.phase === 'final') s.final = ranking(room);
  return s;
}

function broadcast(room) {
  room.touched = Date.now();
  if (room.host) send(room.host, hostState(room));
  for (const p of room.players.values()) if (p.ws) send(p.ws, playerState(room, p));
}

// ---------- سير اللعبة ----------
function currentQ(room) {
  return room.game?.deck[room.game.index];
}

function applyPoints(room, pid, ok) {
  // نقاط السؤال بتتحسب عند الكشف؛ أي تعديل بعد الكشف بيتطبق فورًا من غير تكرار
  const g = room.game, q = currentQ(room);
  const p = room.players.get(pid);
  if (!g || !q || !p) return;
  const r = g.res.get(pid) || { text: null, ms: null, auto: null, ok: false, manual: false };
  if (r.ok === ok) return;
  r.ok = ok;
  r.manual = r.text == null || ok !== r.auto;
  g.res.set(pid, r);
  if (room.phase === 'reveal') p.score += ok ? POINTS[q.level] : -POINTS[q.level];
}

function prepareQuestion(room) {
  const g = room.game;
  room.phase = 'ready';
  g.res = new Map();
  g.showAt = null;
  g.endsAt = null;
  for (const p of room.players.values()) p.waiting = false; // اللي دخل متأخر يلحق السؤال ده
}

function finishGame(room) {
  room.phase = 'final';
}

// ---------- الرسائل ----------
function attachHost(room, ws) {
  if (room.host && room.host !== ws) {
    send(room.host, { t: 'closed', reason: 'host_elsewhere', msg: 'الروم اتفتحت كحكم من جهاز تاني' });
    room.host.ctx = null;
  }
  room.host = ws;
  room.hostOnline = true;
  room.hostLeftAt = null;
  ws.ctx = { room: room.code, role: 'host' };
}

function joinRoom(ws, m) {
  const code = normCode(m.code);
  if (code.length !== 6) return error(ws, 'bad_code', 'الكود لازم يكون 6 حروف/أرقام');
  const room = rooms.get(code);
  if (!room) return error(ws, 'no_room', 'مفيش روم بالكود ده، اتأكد منه من الحكم');

  // رجوع بنفس الجهاز
  if (m.token) {
    if (room.kicked.has(m.token)) return error(ws, 'kicked', 'الحكم طلعك من الروم دي');
    const p = [...room.players.values()].find((x) => x.token === m.token);
    if (p) return attachPlayer(room, p, ws);
  }
  const name = cleanText(m.name, 20);
  if (name.length < 2) return error(ws, 'bad_name', 'اكتب اسمك (حرفين على الأقل)');
  const same = [...room.players.values()].find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (same) {
    // رجوع بنفس الاسم من جهاز تاني لو صاحبه مش متصل
    if (!same.online) return attachPlayer(room, same, ws);
    return error(ws, 'name_taken', 'الاسم ده موجود في الروم، اختار اسم تاني');
  }
  if (room.players.size >= MAX_PLAYERS) return error(ws, 'room_full', 'الروم مليانة');

  const p = {
    id: 'p' + (++room.seq), name, token: token(), score: 0, ws: null, online: false,
    // اللي يدخل والسؤال ظاهر يستنى السؤال اللي بعده
    waiting: room.phase === 'question' || room.phase === 'reveal',
  };
  room.players.set(p.id, p);
  attachPlayer(room, p, ws);
}

function attachPlayer(room, p, ws) {
  if (p.ws && p.ws !== ws) {
    send(p.ws, { t: 'closed', reason: 'elsewhere', msg: 'دخلت بنفس الاسم من جهاز تاني' });
    p.ws.ctx = null;
  }
  p.ws = ws;
  p.online = true;
  ws.ctx = { room: room.code, role: 'player', pid: p.id };
  send(ws, { t: 'joined', code: room.code, token: p.token, name: p.name, pid: p.id });
  broadcast(room);
}

function hostAction(room, ws, m) {
  const g = room.game;
  switch (m.t) {
    case 'start_game': {
      if (room.phase !== 'lobby' && room.phase !== 'final') return;
      const level = ['medium', 'hard', 'mixed'].includes(m.level) ? m.level : 'mixed';
      const count = m.count === 'all' ? 'all' : [10, 20].includes(Number(m.count)) ? Number(m.count) : 10;
      const timer = [0, 15, 20, 30, 45, 60].includes(Number(m.timer)) ? Number(m.timer) : 0;
      const section = SECTIONS[m.section] || m.section === 'mixed' ? m.section : 'emoji';
      room.settings = { section, level, count, timer };
      const deck = buildDeck(room, room.settings, sanitizeCustom(m.custom));
      if (!deck.length) return error(ws, 'empty', 'مفيش أسئلة بالمستوى ده');
      for (const p of room.players.values()) p.score = 0;
      room.game = { deck, index: 0, res: new Map() };
      room.gameNo++;
      prepareQuestion(room);
      break;
    }
    case 'show': {
      if (room.phase !== 'ready' || !g) return;
      room.phase = 'question';
      g.showAt = Date.now() + SHOW_LEAD_MS;
      g.endsAt = room.settings.timer ? g.showAt + room.settings.timer * 1000 : null;
      room.used.add(currentQ(room).id);
      break;
    }
    case 'skip': {
      // تبديل السؤال قبل إظهاره (لو الحكم شايفه مش مناسب)
      if (room.phase !== 'ready' || !g) return;
      g.deck.splice(g.index, 1);
      if (g.index >= g.deck.length) { finishGame(room); break; }
      prepareQuestion(room);
      break;
    }
    case 'reveal': {
      if (room.phase !== 'question' || !g) return;
      room.phase = 'reveal';
      const q = currentQ(room);
      for (const [pid, r] of g.res) {
        const p = room.players.get(pid);
        if (p && r.ok) p.score += POINTS[q.level];
      }
      break;
    }
    case 'mark': {
      // نقطة يدوية للي جاوب بصوته، أو تصحيح حكم الإجابة المكتوبة
      if ((room.phase !== 'question' && room.phase !== 'reveal') || !g) return;
      const p = room.players.get(m.pid);
      if (!p || p.waiting) return;
      applyPoints(room, p.id, !!m.ok);
      break;
    }
    case 'next': {
      if (room.phase !== 'reveal' || !g) return;
      if (g.index + 1 >= g.deck.length) { finishGame(room); break; }
      g.index++;
      prepareQuestion(room);
      break;
    }
    case 'end_game': {
      if (!g || room.phase === 'lobby' || room.phase === 'final') return;
      // لو السؤال ظاهر ولسه ما اتكشفش، نقاطه ما بتتحسبش
      finishGame(room);
      break;
    }
    case 'to_lobby': {
      if (room.phase !== 'final') return;
      room.phase = 'lobby';
      room.game = null;
      for (const p of room.players.values()) p.waiting = false;
      break;
    }
    case 'kick': {
      const p = room.players.get(m.pid);
      if (!p) return;
      room.kicked.add(p.token);
      room.players.delete(p.id);
      g?.res?.delete(p.id);
      if (p.ws) {
        send(p.ws, { t: 'closed', reason: 'kicked', msg: 'الحكم طلعك من الروم' });
        p.ws.ctx = null;
      }
      break;
    }
    case 'close_room': {
      closeRoom(room, 'closed', 'الحكم قفل الروم');
      return;
    }
    default:
      return;
  }
  broadcast(room);
}

function closeRoom(room, reason, msg) {
  for (const p of room.players.values()) {
    if (p.ws) { send(p.ws, { t: 'closed', reason, msg }); p.ws.ctx = null; }
  }
  if (room.host) { send(room.host, { t: 'closed', reason, msg }); room.host.ctx = null; }
  rooms.delete(room.code);
}

function handle(ws, m) {
  const ctx = ws.ctx;
  const room = ctx ? rooms.get(ctx.room) : null;

  switch (m.t) {
    case 'ping':
      return send(ws, { t: 'pong', c: m.c, s: Date.now() });

    case 'create': {
      const code = newCode();
      if (!code) return error(ws, 'busy', 'السيرفر مشغول، جرب تاني');
      const r = {
        code, hostToken: token(), host: null, hostOnline: false, hostLeftAt: null,
        players: new Map(), kicked: new Set(), used: new Set(), seq: 0, gameNo: 0,
        phase: 'lobby', settings: { section: 'emoji', level: 'mixed', count: 10, timer: 0 }, game: null,
        created: Date.now(), touched: Date.now(),
      };
      rooms.set(code, r);
      attachHost(r, ws);
      send(ws, { t: 'created', code, token: r.hostToken });
      return broadcast(r);
    }

    case 'host_resume': {
      const r = rooms.get(normCode(m.code));
      if (!r) return send(ws, { t: 'closed', reason: 'no_room', msg: 'الروم دي اتقفلت أو انتهت' });
      if (r.hostToken !== m.token) return error(ws, 'not_host', 'مش مسموح تدخل كحكم للروم دي');
      attachHost(r, ws);
      send(ws, { t: 'created', code: r.code, token: r.hostToken });
      return broadcast(r);
    }

    case 'join':
      return joinRoom(ws, m);

    case 'answer': {
      if (!room || ctx.role !== 'player') return;
      const p = room.players.get(ctx.pid);
      const g = room.game;
      if (!p || !g || room.phase !== 'question') return error(ws, 'late', 'السؤال مش مفتوح دلوقتي');
      if (p.waiting) return error(ws, 'waiting', 'استنى السؤال الجاي');
      if (g.res.get(p.id)?.text != null) return error(ws, 'once', 'إنت جاوبت خلاص');
      if (g.endsAt && Date.now() > g.endsAt + ANSWER_GRACE_MS) return error(ws, 'time', 'الوقت خلص');
      const text = cleanText(m.text, 80);
      if (!text) return error(ws, 'empty', 'اكتب إجابة الأول');
      const q = currentQ(room);
      const auto = isCorrect(text, q.answer, q.alts);
      const prev = g.res.get(p.id); // لو الحكم ادّاه نقطة يدوي قبل ما يكتب، نحافظ عليها
      const ms = Math.max(0, Math.min(Number(m.ms) || Date.now() - g.showAt, 36e5));
      g.res.set(p.id, { text, ms, auto, ok: prev?.manual ? prev.ok : auto, manual: !!prev?.manual });
      send(ws, { t: 'answered' });
      return broadcast(room);
    }

    case 'leave': {
      if (!room || ctx.role !== 'player') return;
      const p = room.players.get(ctx.pid);
      if (p) { room.players.delete(p.id); room.game?.res?.delete(p.id); }
      ws.ctx = null;
      return broadcast(room);
    }

    default:
      if (!room || ctx.role !== 'host' || room.host !== ws) return error(ws, 'not_host', 'الأمر ده للحكم بس');
      return hostAction(room, ws, m);
  }
}

// ---------- واجهة للسيرفر ----------
export function openSocket(ws) {
  ws.ctx = null;
}

export function onMessage(ws, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (!m || typeof m.t !== 'string') return;
  try { handle(ws, m); } catch (e) {
    console.error(e);
    error(ws, 'server', 'حصلت مشكلة في السيرفر، جرب تاني');
  }
}

export function closeSocket(ws) {
  const ctx = ws.ctx;
  ws.ctx = null;
  if (!ctx) return;
  const room = rooms.get(ctx.room);
  if (!room) return;
  if (ctx.role === 'host' && room.host === ws) {
    room.host = null;
    room.hostOnline = false;
    room.hostLeftAt = Date.now();
  } else if (ctx.role === 'player') {
    const p = room.players.get(ctx.pid);
    if (p && p.ws === ws) { p.ws = null; p.online = false; }
  }
  broadcast(room);
}

export function sweepRooms() {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    const anyone = room.host || [...room.players.values()].some((p) => p.online);
    if (!room.hostOnline && room.hostLeftAt && now - room.hostLeftAt > HOST_GRACE_MS) {
      closeRoom(room, 'host_left', 'الحكم غادر والروم اتقفلت');
    } else if (now - room.touched > ROOM_IDLE_MS || (!anyone && now - room.touched > ROOM_EMPTY_MS)) {
      closeRoom(room, 'idle', 'الروم اتقفلت لعدم النشاط');
    }
  }
}

export function roomCount() {
  return rooms.size;
}
