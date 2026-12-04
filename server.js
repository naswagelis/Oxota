const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const ROOM_NAMES = ['oxota1', 'oxota2', 'oxota3'];
const PHASE_SEC = 60;

const MONSTER_HP = {
  deer: 3,
  rabbit: 1,
  raccoon: 6,
  wolf: 7,
  bear: 18,
  stag: 12,
  boar: 10,
  stalker: 14,
  cuckoo: 5,
  badger: 10,
  goat: 6,
  bandit: 5
};

const rooms = new Map();

function createRoom(name) {
  return {
    name,
    clients: new Map(), // ws -> playerObj
    nextNid: 1,
    nextBid: 1,
    creatures: new Map(), // nid -> { n, t, x, z, hp, maxHp, dir, gold, dead }
    builds: new Map(), // id -> { id, kind, x, y, z, ry, hp }
    cart: { x: -11, y: 0, z: 9, ry: 0, speed: 0, driverId: null },
    phase: { night: false, day: 1, t: PHASE_SEC, pit: 100 },
    goal: 300,
    totalEarned: 0,
    snapTimer: 0,
    lastTick: Date.now()
  };
}

for (const name of ROOM_NAMES) {
  rooms.set(name, createRoom(name));
}

function getRoomsSummary() {
  return [...rooms.values()].map(r => ({
    name: r.name,
    players: r.clients.size,
    maxPlayers: 2,
    night: r.phase.night,
    day: r.phase.day
  }));
}

function broadcast(room, msgObj, exceptWs = null) {
  const raw = JSON.stringify(msgObj);
  for (const [ws] of room.clients) {
    if (ws !== exceptWs && ws.readyState === 1) {
      ws.send(raw);
    }
  }
}

function buildSnapshot(room) {
  const list = [];
  for (const c of room.creatures.values()) {
    if (c.hp > 0) {
      list.push({
        n: c.n,
        t: c.t,
        x: Number(c.x.toFixed(2)),
        z: Number(c.z.toFixed(2)),
        hp: Number(c.hp.toFixed(1)),
        maxHp: Number(c.maxHp.toFixed(1)),
        dir: Number(c.dir.toFixed(2)),
        gold: !!c.gold
      });
    }
  }
  const buildsList = [...room.builds.values()].map(b => ({
    id: b.id,
    kind: b.kind,
    x: Number(b.x.toFixed(2)),
    y: Number(b.y.toFixed(2)),
    z: Number(b.z.toFixed(2)),
    ry: Number(b.ry.toFixed(2)),
    hp: b.hp
  }));
  return {
    type: 'snap',
    creatures: list,
    builds: buildsList,
    cart: {
      x: Number(room.cart.x.toFixed(2)),
      y: Number(room.cart.y.toFixed(2)),
      z: Number(room.cart.z.toFixed(2)),
      ry: Number(room.cart.ry.toFixed(2)),
      speed: Number(room.cart.speed.toFixed(2)),
      driverId: room.cart.driverId
    },
    phase: {
      night: room.phase.night,
      day: room.phase.day,
      t: Number(room.phase.t.toFixed(1)),
      pit: Number(room.phase.pit.toFixed(1))
    },
    total: room.totalEarned,
    goal: room.goal
  };
}

function getPlayersList(room, excludeId = null) {
  const out = [];
  for (const p of room.clients.values()) {
    if (p.id !== excludeId) {
      out.push({
        id: p.id,
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: p.yaw,
        pitch: p.pitch,
        speed: p.speed,
        jumping: p.jumping,
        crouching: p.crouching,
        aiming: p.aiming,
        flashOn: p.flashOn,
        weapon: p.weapon,
        dead: p.dead,
        earned: p.earned
      });
    }
  }
  return out;
}

function recalcTotal(room) {
  let sum = 0;
  for (const p of room.clients.values()) {
    sum += Number(p.earned || 0);
  }
  room.totalEarned = sum;
}

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  if (req.url && req.url.startsWith('/rooms')) {
    res.end(JSON.stringify({ rooms: getRoomsSummary() }));
  } else {
    res.end(JSON.stringify({ ok: true, service: 'MAWWOOD WS SERVER' }));
  }
});

const wss = new WebSocketServer({ server });
let nextPlayerId = 1;

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const roomName = (url.searchParams.get('room') || 'oxota1').slice(0, 24);
  if (!rooms.has(roomName)) {
    rooms.set(roomName, createRoom(roomName));
  }
  const room = rooms.get(roomName);

  const player = {
    id: `p_${nextPlayerId++}`,
    ws,
    x: room.clients.size === 0 ? 0 : 2.2,
    y: 0,
    z: 10,
    yaw: 0,
    pitch: 0,
    speed: 0,
    jumping: false,
    crouching: false,
    aiming: false,
    flashOn: true,
    weapon: 'shotgun',
    dead: false,
    earned: 0
  };

  room.clients.set(ws, player);
  const isHost = room.clients.size === 1;

  ws.send(JSON.stringify({
    type: 'welcome',
    id: player.id,
    room: roomName,
    isHost,
    goal: room.goal,
    total: room.totalEarned,
    players: getPlayersList(room, player.id),
    snap: buildSnapshot(room)
  }));

  broadcast(room, {
    type: 'join',
    id: player.id,
    x: player.x,
    y: player.y,
    z: player.z,
    yaw: player.yaw,
    weapon: player.weapon
  }, ws);

  ws.on('message', raw => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'state') {
      player.x = Number(msg.x) || 0;
      player.y = Number(msg.y) || 0;
      player.z = Number(msg.z) || 0;
      player.yaw = Number(msg.yaw) || 0;
      player.pitch = Number(msg.pitch) || 0;
      player.speed = Number(msg.speed) || 0;
      player.jumping = !!msg.jumping;
      player.crouching = !!msg.crouching;
      player.aiming = !!msg.aiming;
      player.flashOn = msg.flashOn !== undefined ? !!msg.flashOn : player.flashOn;
      if (typeof msg.weapon === 'string') player.weapon = msg.weapon;
      player.dead = !!msg.dead;

      broadcast(room, {
        type: 'state',
        id: player.id,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        pitch: player.pitch,
        speed: player.speed,
        jumping: player.jumping,
        crouching: player.crouching,
        aiming: player.aiming,
        flashOn: player.flashOn,
        weapon: player.weapon,
        dead: player.dead
      }, ws);
      return;
    }

    if (msg.type === 'earned') {
      player.earned = Math.max(0, Number(msg.v) || 0);
      recalcTotal(room);
      broadcast(room, {
        type: 'earned',
        id: player.id,
        v: player.earned,
        total: room.totalEarned,
        goal: room.goal
      });
      return;
    }

    if (msg.type === 'action' || msg.type === 'sound' || msg.type === 'fx' || msg.type === 'chat') {
      broadcast(room, { ...msg, id: player.id }, ws);
      return;
    }

    if (msg.type === 'cart') {
      room.cart.x = Number(msg.x ?? room.cart.x);
      room.cart.y = Number(msg.y ?? room.cart.y);
      room.cart.z = Number(msg.z ?? room.cart.z);
      room.cart.ry = Number(msg.ry ?? room.cart.ry);
      room.cart.speed = Number(msg.speed ?? room.cart.speed);
      room.cart.driverId = msg.driving ? player.id : (room.cart.driverId === player.id ? null : room.cart.driverId);
      broadcast(room, {
        type: 'cart',
        id: player.id,
        x: room.cart.x,
        y: room.cart.y,
        z: room.cart.z,
        ry: room.cart.ry,
        speed: room.cart.speed,
        driving: !!msg.driving
      }, ws);
      return;
    }

    if (msg.type === 'build') {
      const bid = `b_${room.nextBid++}`;
      const bObj = {
        id: bid,
        kind: msg.kind === 'turret' ? 'turret' : 'wall',
        x: Number(msg.x) || 0,
        y: Number(msg.y) || 0,
        z: Number(msg.z) || 0,
        ry: Number(msg.ry) || 0,
        hp: msg.kind === 'turret' ? 60 : 100
      };
      room.builds.set(bid, bObj);
      broadcast(room, { type: 'build', id: player.id, build: bObj });
      return;
    }

    if (msg.type === 'creature_sync') {
      // Обновление позиций/живых монстров от ведущего игрока (или авторитативного владельца)
      const incoming = Array.isArray(msg.creatures) ? msg.creatures : [];
      const activeNids = new Set();
      for (const item of incoming) {
        if (!item || typeof item.n !== 'number') continue;
        activeNids.add(item.n);
        const baseMax = MONSTER_HP[item.t] || 6;
        const maxHp = Number(item.maxHp) || baseMax;
        const prev = room.creatures.get(item.n);
        room.creatures.set(item.n, {
          n: item.n,
          t: item.t || (prev && prev.t) || 'wolf',
          x: Number(item.x) || 0,
          z: Number(item.z) || 0,
          hp: prev && prev.hp !== undefined && Math.abs(prev.hp - item.hp) > 0.01 ? Math.min(prev.hp, Number(item.hp) || maxHp) : (Number(item.hp) || maxHp),
          maxHp,
          dir: Number(item.dir) || 0,
          gold: !!(item.gold ?? (prev && prev.gold))
        });
      }
      for (const nid of [...room.creatures.keys()]) {
        if (!activeNids.has(nid)) {
          room.creatures.delete(nid);
        }
      }
      broadcast(room, { type: 'creature_sync', creatures: [...room.creatures.values()] }, ws);
      return;
    }

    if (msg.type === 'hit') {
      const nid = Number(msg.nid);
      const dmg = Math.max(0.5, Number(msg.dmg) || 1);
      const c = room.creatures.get(nid);
      if (!c) return;
      c.hp = Math.max(0, c.hp - dmg);
      const killed = c.hp <= 0;
      if (killed) {
        room.creatures.delete(nid);
      }
      broadcast(room, {
        type: 'hit',
        by: player.id,
        nid,
        hp: c.hp,
        maxHp: c.maxHp,
        dmg,
        killed,
        dir: msg.dir || { x: 0, y: 0, z: 1 }
      });
      return;
    }

    if (msg.type === 'phase') {
      room.phase = {
        night: !!msg.night,
        day: Number(msg.day) || room.phase.day,
        t: Number(msg.t) || PHASE_SEC,
        pit: Number(msg.pit) ?? room.phase.pit
      };
      broadcast(room, { type: 'phase', phase: room.phase }, ws);
    }
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    if (room.cart.driverId === player.id) {
      room.cart.driverId = null;
    }
    recalcTotal(room);
    broadcast(room, {
      type: 'leave',
      id: player.id,
      total: room.totalEarned
    });
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const dt = Math.min(0.2, (now - room.lastTick) / 1000);
    room.lastTick = now;
    if (room.clients.size === 0) continue;

    room.phase.t -= dt;
    room.phase.pit = Math.max(0, room.phase.pit - dt * 0.75);
    if (room.phase.t <= 0) {
      room.phase.night = !room.phase.night;
      room.phase.t = PHASE_SEC;
      if (!room.phase.night) {
        room.phase.day += 1;
      }
    }

    room.snapTimer += dt;
    if (room.snapTimer >= 0.25) {
      room.snapTimer = 0;
      broadcast(room, buildSnapshot(room));
    }
  }
}, 100);

server.listen(PORT, () => {
  console.log(`MAWWOOD server running on port ${PORT}`);
});
          
