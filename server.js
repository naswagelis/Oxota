'use strict';
// MAWWOOD — сервер совместной охоты.
// Ведёт общих монстров и добычу, relay позиций игроков, выстрелов и урона.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const PUBLIC = path.join(__dirname, 'public');
const WORLD = 90, PHASE = 60, PREY_TARGET = 14, MONSTER_MAX = 7, TICK = 0.05;

// Параметры совпадают с KINDS из index.html
const KINDS = {
  deer:    { hp: 3,  speed: 5.5, r: 0.9, h: 1.3, prey: true },
  rabbit:  { hp: 1,  speed: 6.5, r: 0.5, h: 0.4, prey: true },
  wolf:    { hp: 5,  speed: 4.6, r: 0.9, h: 1.0, monster: true, dmg: 8,  range: 1.8 },
  stalker: { hp: 12, speed: 3.6, r: 1.1, h: 3.0, monster: true, dmg: 15, range: 2.2 },
  mimic:   { hp: 16, speed: 2.6, r: 0.9, h: 2.4, monster: true, dmg: 12, range: 2.0 }
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => (Number.isFinite(+v) ? +v : 0);
const rooms = new Map();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

// ---------- HTTP: отдаём игру и healthcheck ----------
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- Комнаты ----------
function newRoom(name) {
  return {
    name, clients: new Map(), players: new Map(), creatures: new Map(),
    night: false, left: PHASE, day: 1, nextId: 1, nextClient: 1,
    spawnT: 0, restockT: 0, snapT: 0
  };
}
function getRoom(name) {
  let room = rooms.get(name);
  if (!room) { room = newRoom(name); rooms.set(name, room); restock(room); }
  return room;
}
function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj, exceptId) {
  const s = JSON.stringify(obj);
  for (const [id, c] of room.clients) if (id !== exceptId && c.ws.readyState === 1) c.ws.send(s);
}
function pose(p) { return { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, spd: p.spd, light: p.light }; }

// ---------- Существа ----------
function addCre(room, type, x, z) {
  const k = KINDS[type], id = room.nextId++;
  const c = { id, type, x, z, dir: Math.random() * 6.28, turn: 0, cd: 1, flee: 0, hp: k.hp,
    gold: !!k.prey && Math.random() < 0.1, moving: false };
  room.creatures.set(id, c);
  return c;
}
function randPos(room, minD, maxD) {
  const ps = [...room.players.values()].filter(p => p.live);
  const base = ps.length ? ps[(Math.random() * ps.length) | 0] : { x: 0, z: 0 };
  for (let n = 0; n < 20; n++) {
    const a = Math.random() * Math.PI * 2, d = minD + Math.random() * (maxD - minD);
    const x = clamp(base.x + Math.cos(a) * d, -WORLD, WORLD), z = clamp(base.z + Math.sin(a) * d, -WORLD, WORLD);
    if (Math.hypot(x, z) >= 15) return { x, z };
  }
  return { x: 20, z: 20 };
}
function restock(room) {
  let prey = 0;
  for (const c of room.creatures.values()) if (KINDS[c.type].prey) prey++;
  for (; prey < PREY_TARGET; prey++) {
    const p = randPos(room, 28, 55);
    addCre(room, Math.random() < 0.5 ? 'deer' : 'rabbit', p.x, p.z);
  }
}
function moveC(c, speed, dt) {
  c.x = clamp(c.x + Math.sin(c.dir) * speed * dt, -WORLD, WORLD);
  c.z = clamp(c.z + Math.cos(c.dir) * speed * dt, -WORLD, WORLD);
}

// ---------- Симуляция (20 раз в секунду) ----------
function step(room, dt) {
  const now = Date.now();
  const live = [];
  for (const p of room.players.values()) { p.live = now - p.seen < 4000; if (p.live) live.push(p); }

  // день / ночь
  room.left -= dt;
  if (room.left <= 0) {
    room.night = !room.night; room.left = PHASE; room.spawnT = 0;
    if (room.night) {
      for (const c of [...room.creatures.values()]) if (KINDS[c.type].prey) room.creatures.delete(c.id);
    } else {
      room.day++;
      for (const c of [...room.creatures.values()]) if (KINDS[c.type].monster) room.creatures.delete(c.id);
      restock(room);
    }
    broadcast(room, { t: 'phase', night: room.night, day: room.day, left: room.left });
  }
  if (!room.night) {
    room.restockT -= dt;
    if (room.restockT <= 0) { room.restockT = 15; restock(room); }
  } else {
    room.spawnT -= dt;
    let mon = 0;
    for (const c of room.creatures.values()) if (KINDS[c.type].monster) mon++;
    if (room.spawnT <= 0 && mon < MONSTER_MAX && live.length) {
      room.spawnT = Math.max(4, 9 - room.day);
      const r = Math.random();
      const type = r < 0.55 ? 'wolf' : (r < 0.8 || room.day < 2) ? 'stalker' : 'mimic';
      const p = randPos(room, 28, 55);
      addCre(room, type, p.x, p.z);
    }
  }

  // поведение существ
  for (const c of room.creatures.values()) {
    const k = KINDS[c.type];
    c.cd -= dt; c.turn -= dt; c.flee -= dt;
    let best = null, bd = Infinity;
    for (const p of live) { const d = Math.hypot(p.x - c.x, p.z - c.z); if (d < bd) { bd = d; best = p; } }
    let moving = false;
    if (k.prey) {
      let speed = k.speed;
      if (best && (bd < 11 || c.flee > 0)) {
        c.dir = Math.atan2(c.x - best.x, c.z - best.z);
      } else {
        speed *= 0.25;
        if (c.turn <= 0) { c.dir = Math.random() * 6.28; c.turn = 1 + Math.random() * 3; }
      }
      const r0 = Math.hypot(c.x, c.z);
      if (Math.abs(c.x) > WORLD - 3 || Math.abs(c.z) > WORLD - 3 || r0 < 15)
        c.dir = Math.atan2(c.x, c.z) + (r0 < 15 ? 0 : Math.PI);
      moveC(c, speed, dt); moving = true;
    } else if (best) {
      c.dir = Math.atan2(best.x - c.x, best.z - c.z);
      if (bd > k.range) { moveC(c, k.speed, dt); moving = true; }
      else if (c.cd <= 0) {
        c.cd = 1.2;
        const pc = room.clients.get(best.id);
        if (pc) send(pc.ws, { t: 'hurt', dmg: k.dmg });
      }
    }
    c.moving = moving;
  }

  // снимок существ 10 раз в секунду
  room.snapT -= dt;
  if (room.snapT <= 0) {
    room.snapT = 0.1;
    broadcast(room, { t: 'cre', list: [...room.creatures.values()].map(c => ({
      id: c.id, type: c.type, x: +c.x.toFixed(2), z: +c.z.toFixed(2), dir: +c.dir.toFixed(2), hp: c.hp, g: c.gold ? 1 : 0
    })) });
  }
}
setInterval(() => { for (const room of rooms.values()) step(room, TICK); }, TICK * 1000);

// ---------- Подключения ----------
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
  const raw = new URL(req.url, 'http://x').searchParams.get('room') || 'lobby';
  const name = raw.replace(/[^\w-]/g, '').slice(0, 32) || 'lobby';
  const room = getRoom(name);
  const id = room.nextClient++;
  room.clients.set(id, { ws });

  send(ws, { t: 'welcome', id });
  send(ws, { t: 'phase', night: room.night, day: room.day, left: room.left });
  for (const p of room.players.values()) send(ws, { t: 'p', id: p.id, ...pose(p) });

  ws.on('message', data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'p') {
      const p = room.players.get(id) || { id };
      Object.assign(p, {
        x: num(m.x), y: num(m.y), z: num(m.z), yaw: num(m.yaw), pitch: num(m.pitch),
        spd: clamp(num(m.spd), 0, 20), light: !!m.light, seen: Date.now()
      });
      room.players.set(id, p);
      broadcast(room, { t: 'p', id, ...pose(p) }, id);
    } else if (m.t === 'shot') {
      broadcast(room, { t: 'shot', id, w: String(m.w || '').slice(0, 20) }, id);
    } else if (m.t === 'hit') {
      const c = room.creatures.get(num(m.sid));
      if (!c) return;
      const dmg = clamp(Math.round(num(m.dmg)), 1, 40);
      const d = Array.isArray(m.d) ? [num(m.d[0]), num(m.d[1]), num(m.d[2])] : [0, 0, 1];
      c.hp -= dmg;
      if (KINDS[c.type].prey) c.flee = 5;
      if (c.hp <= 0) { room.creatures.delete(c.id); broadcast(room, { t: 'dead', sid: c.id, by: id, d }); }
      else broadcast(room, { t: 'hitfx', sid: c.id, dmg, d });
    }
  });

  ws.on('close', () => {
    room.clients.delete(id); room.players.delete(id);
    broadcast(room, { t: 'bye', id });
    if (room.clients.size === 0) rooms.delete(name);
  });
  ws.on('error', () => {});
});

server.listen(PORT, () => console.log('MAWWOOD server on port ' + PORT));
  
