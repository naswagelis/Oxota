'use strict';
// MAWWOOD — сервер онлайн-комнат (модель «хост + гость»).
// Хост ведёт мир и шлёт снимки, гость получает их. Сервер пересылает сообщения
// и считает общую сумму денег команды.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const PUBLIC = path.join(__dirname, 'public');
const ROOM_NAMES = ['oxota1'];
const MAX_PLAYERS = 2;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' };
let nextId = 1;

const rand = (a, b) => a + Math.random() * (b - a);
const num = v => (Number.isFinite(+v) ? +v : 0);
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };

function newRoom(name) {
  return { name, clients: new Map(), host: null, goal: Math.round(rand(1000, 2500) / 50) * 50,
    earned: new Map(), pos: new Map(), total: 0 };
}
const rooms = new Map(ROOM_NAMES.map(n => [n, newRoom(n)]));

function broadcast(room, o, exceptId) {
  const s = JSON.stringify(o);
  for (const [id, ws] of room.clients) if (id !== exceptId && ws.readyState === 1) ws.send(s);
}
function recalcTotal(room) {
  let t = 0; for (const v of room.earned.values()) t += v;
  room.total = t;
}

// ---------- HTTP: игра, список комнат, healthcheck ----------
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (urlPath === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (urlPath === '/rooms') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify([...rooms.values()].map(r => ({ name: r.name, players: r.clients.size, max: MAX_PLAYERS }))));
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- WebSocket: клиент подключается к любому пути ----------
const wss = new WebSocketServer({ server });
wss.on('connection', (ws, req) => {
  const name = new URL(req.url, 'http://x').searchParams.get('room') || '';
  const room = rooms.get(name);
  if (!room) { send(ws, { type: 'noroom' }); return ws.close(); }
  if (room.clients.size >= MAX_PLAYERS) { send(ws, { type: 'full' }); return ws.close(); }

  const id = nextId++;
  const isHost = room.host === null;
  if (isHost) room.host = id;
  room.clients.set(id, ws);
  room.pos.set(id, { x: 0, z: 10, yaw: 0, dead: false });
  room.earned.set(id, 0);

  const others = [...room.pos].filter(([pid]) => pid !== id).map(([pid, p]) => ({ id: pid, x: p.x, z: p.z, yaw: p.yaw }));
  send(ws, { type: 'welcome', id, isHost, goal: room.goal, total: room.total, players: others });
  broadcast(room, { type: 'join', id }, id);

  ws.on('message', data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'state') {
      const p = { x: num(m.x), z: num(m.z), yaw: num(m.yaw), dead: !!m.dead };
      room.pos.set(id, p);
      broadcast(room, { type: 'pos', id, x: p.x, z: p.z, yaw: p.yaw, dead: p.dead }, id);
    } else if (m.type === 'snap') {
      // снимок мира шлёт только хост
      if (id === room.host) broadcast(room, { ...m, type: 'snap' }, id);
    } else if (m.type === 'hit') {
      // гость попал в существо: урон применяет хост
      const hostWs = room.clients.get(room.host);
      if (id !== room.host && hostWs) send(hostWs, { type: 'hit', nid: num(m.nid), dmg: num(m.dmg) });
    } else if (m.type === 'earned') {
      room.earned.set(id, Math.max(0, num(m.v)));
      recalcTotal(room);
      broadcast(room, { type: 'team', total: room.total, goal: room.goal });
    }
  });

  ws.on('close', () => {
    room.clients.delete(id); room.pos.delete(id); room.earned.delete(id);
    broadcast(room, { type: 'leave', id });
    if (id === room.host) {
      room.host = null;
      broadcast(room, { type: 'hostLeft' });
    }
    recalcTotal(room);
    broadcast(room, { type: 'team', total: room.total, goal: room.goal });
    if (room.clients.size === 0) {
      // комната пуста — начинаем новую игру с новой целью
      Object.assign(room, newRoom(room.name), { clients: new Map() });
      rooms.set(room.name, room);
    }
  });
  ws.on('error', () => {});
});

server.listen(PORT, () => console.log('MAWWOOD server on port ' + PORT));
              
