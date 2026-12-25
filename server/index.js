import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { attachRiverRooms } from './river-rooms.js';

const PORT = Number(process.env.PORT || process.env.GAME_PORT || 2567);
const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST_DIR = resolve(PROJECT_ROOT, 'dist');
const MIME_TYPES = { '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const WIDTH = 14;
const HEIGHT = 9;
const ROUND_SECONDS = 90;
const BASE_MAP = [
  '##############',
  '#....#......P#',
  '#............#',
  '#....#.......#',
  '######D#######',
  '#............#',
  '#....#.......#',
  '#..#........K#',
  '##############',
];
const SPAWN = { x: 2, y: 7 };
const EXIT = { x: 1, y: 1 };
const PACKAGE_START = { x: 12, y: 1 };
const KEYCARD = { x: 12, y: 7 };
const DOOR = { x: 6, y: 4 };
const GUARD_START = { x: 4, y: 4 };
const CAMERA = { x: 10, y: 6 };
const DIRECTIONS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const GUARD_PATROLS = [
  [{ x: 3, y: 2 }, { x: 9, y: 2 }, { x: 11, y: 3 }, { x: 7, y: 3 }],
  [{ x: 3, y: 3 }, { x: 8, y: 3 }, { x: 10, y: 2 }, { x: 5, y: 2 }],
  [{ x: 10, y: 3 }, { x: 7, y: 2 }, { x: 4, y: 2 }, { x: 3, y: 3 }],
];
const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const rooms = new Map();
const sockets = new WeakMap();

function code() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(randomBytes(5), (byte) => alphabet[byte % alphabet.length]).join('');
}
function send(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}
function playerName(value) {
  const safe = String(value ?? '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 18);
  return safe || 'Partner';
}
function roomMessage(room, text, kind = 'system', from = '') {
  room.messages.push({ id: `${Date.now()}-${Math.random()}`, text: String(text).slice(0, 90), kind, from, time: Date.now() });
  room.messages = room.messages.slice(-24);
}
function makeRoom(socket, name, role) {
  let roomCode = code();
  while (rooms.has(roomCode)) roomCode = code();
  const room = {
    code: roomCode,
    players: new Map(),
    phase: 'lobby',
    timeLeft: ROUND_SECONDS,
    alarm: 0,
    runner: { ...SPAWN },
    package: { ...PACKAGE_START },
    hasPackage: false,
    hasKey: false,
    doorOpen: false,
    guard: { x: GUARD_START.x, y: GUARD_START.y, direction: 1, patrolMin: 3, patrolMax: 10, moveAt: 0 },
    camera: { ...CAMERA, facing: 0, turnAt: 0 },
    guardExposure: 0,
    spottedByCamera: false,
    spottedByGuard: false,
    alertStage: 0,
    noiseTarget: null,
    messages: [],
    lastMoveAt: 0,
    lastNoiseAt: 0,
    tickAt: Date.now(),
    reveal: new Set(),
    waypoint: null,
    result: '',
    resultCopy: '',
    resetAt: 0,
  };
  rooms.set(roomCode, room);
  addPlayer(room, socket, name, role, true);
  roomMessage(room, `${playerName(name)} opened the room.`, 'system');
  return room;
}
function addPlayer(room, socket, name, role, host = false) {
  room.players.set(socket, { name: playerName(name), role, host, joinedAt: Date.now() });
  sockets.set(socket, room);
}
function isWall(x, y, room = null) {
  if (y < 0 || y >= HEIGHT || x < 0 || x >= WIDTH) return true;
  if (BASE_MAP[y][x] === '#') return true;
  return BASE_MAP[y][x] === 'D' && !room?.doorOpen;
}
function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function hasLineOfSight(room, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2);
  for (let i = 1; i < steps; i++) {
    const t = i / steps, x = Math.round(a.x + dx * t), y = Math.round(a.y + dy * t);
    if (isWall(x, y, room)) return false;
  }
  return true;
}
function guardSeesRunner(room) {
  return guardSeesCell(room, room.runner);
}
function guardSeesCell(room, r) {
  const g = room.guard;
  const vx = r.x - g.x, vy = r.y - g.y, range = Math.hypot(vx, vy);
  if (range < .45) return true;
  const rangeLimit = room.alarm >= 70 ? 5 : room.alarm >= 35 ? 4 : 3.2;
  if (range > rangeLimit) return false;
  const facingX = g.directionX ?? g.direction, facingY = g.directionY ?? 0;
  const dot = vx * facingX + vy * facingY;
  if (dot <= 0 || Math.abs(vx * facingY - vy * facingX) > dot * .72) return false;
  return hasLineOfSight(room, g, r);
}
function nextStepToward(room, from, goal) {
  const queue = [{ x: from.x, y: from.y, first: null }];
  const seen = new Set([`${from.x},${from.y}`]);
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (node.x === goal.x && node.y === goal.y) return node.first;
    for (const [dx, dy] of Object.values(DIRECTIONS)) {
      const x = node.x + dx, y = node.y + dy, key = `${x},${y}`;
      if (seen.has(key) || isWall(x, y, room)) continue;
      seen.add(key); queue.push({ x, y, first: node.first || { x, y } });
    }
  }
  return null;
}
function cameraSeesRunner(room) {
  return cameraSeesCell(room, room.runner);
}
function cameraSeesCell(room, r) {
  const c = room.camera;
  const vx = r.x - c.x, vy = r.y - c.y;
  if (Math.hypot(vx, vy) < .55) return true;
  if (Math.hypot(vx, vy) > 4.8) return false;
  const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const [dx, dy] = dirs[c.facing];
  if (vx * dx + vy * dy < 1) return false;
  if (Math.abs(vx * dy - vy * dx) > 1.55) return false;
  const steps = Math.ceil(Math.hypot(vx, vy));
  for (let i = 1; i < steps; i++) {
    const x = Math.round(c.x + vx * i / steps), y = Math.round(c.y + vy * i / steps);
    if (isWall(x, y, room)) return false;
  }
  return true;
}
function revealAround(room) {
  for (let y = Math.max(0, room.runner.y - 3); y <= Math.min(HEIGHT - 1, room.runner.y + 3); y++) {
    for (let x = Math.max(0, room.runner.x - 3); x <= Math.min(WIDTH - 1, room.runner.x + 3); x++) {
      const tile = { x, y };
      if (Math.hypot(x - room.runner.x, y - room.runner.y) <= 3.45 && hasLineOfSight(room, room.runner, tile)) room.reveal.add(`${x},${y}`);
    }
  }
}
function teamView(room, viewer) {
  const isScout = viewer.role === 'scout';
  const visible = new Set();
  if (!isScout) revealAround(room);
  if (isScout) {
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) visible.add(`${x},${y}`);
  } else {
    for (let y = Math.max(0, room.runner.y - 3); y <= Math.min(HEIGHT - 1, room.runner.y + 3); y++) {
      for (let x = Math.max(0, room.runner.x - 3); x <= Math.min(WIDTH - 1, room.runner.x + 3); x++) {
        const tile = { x, y };
        if (Math.hypot(x - room.runner.x, y - room.runner.y) <= 3.45 && hasLineOfSight(room, room.runner, tile)) visible.add(`${x},${y}`);
      }
    }
  }
  const tiles = [];
  for (const key of (isScout ? visible : room.reveal)) {
    const [x, y] = key.split(',').map(Number);
    tiles.push({ x, y, wall: isWall(x, y, room), door: BASE_MAP[y][x] === 'D', doorOpen: room.doorOpen, visible: visible.has(key) });
  }
  const inSight = (predicate) => {
    const cells = [];
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
      const pos = { x, y };
      if (!isWall(x, y, room) && predicate(room, pos) && (isScout || visible.has(`${x},${y}`))) cells.push(pos);
    }
    return cells;
  };
  const runnerVisible = isScout || distance(room.runner, room.guard) <= 4 || distance(room.runner, room.camera) <= 3.5;
  const guardVisible = isScout || room.spottedByGuard || (visible.has(`${room.guard.x},${room.guard.y}`) && !isWall(room.guard.x, room.guard.y, room));
  const cameraVisible = isScout || room.spottedByCamera || (visible.has(`${room.camera.x},${room.camera.y}`) && !isWall(room.camera.x, room.camera.y, room));
  const packageVisible = isScout || (room.hasPackage ? distance(room.runner, EXIT) <= 3.45 : distance(room.runner, room.package) <= 2.35);
  const exitVisible = isScout || visible.has(`${EXIT.x},${EXIT.y}`);
  return {
    type: 'state', roomCode: room.code, phase: room.phase, role: viewer.role, host: viewer.host,
    players: [...room.players.values()].map((p) => ({ name: p.name, role: p.role, host: p.host })),
    map: isScout ? BASE_MAP : null, width: WIDTH, height: HEIGHT, tiles,
    runner: runnerVisible ? room.runner : null, runnerHere: room.runner,
    guard: guardVisible ? { x: room.guard.x, y: room.guard.y, direction: room.guard.direction, mode: room.guard.mode, exposure: Math.min(1, room.guardExposure / 1.25) } : null,
    guardPatrol: isScout ? { route: room.guard.route, nextIndex: room.guard.routeIndex } : null,
    camera: cameraVisible ? { x: room.camera.x, y: room.camera.y, facing: room.camera.facing, turnIn: Math.max(0, room.camera.turnAt - Date.now()) } : null,
    guardSight: inSight(guardSeesCell), cameraSight: inSight(cameraSeesCell),
    package: packageVisible && !room.hasPackage ? room.package : null,
    keycard: !room.hasKey && (isScout || visible.has(`${KEYCARD.x},${KEYCARD.y}`)) ? KEYCARD : null,
    hasKey: room.hasKey, doorOpen: room.doorOpen,
    door: isScout || visible.has(`${DOOR.x},${DOOR.y}`) ? { ...DOOR, open: room.doorOpen } : null,
    hasPackage: room.hasPackage, exit: exitVisible ? EXIT : null,
    spottedByCamera: room.spottedByCamera, spottedByGuard: room.spottedByGuard,
    noiseTarget: room.noiseTarget && room.noiseTarget.until > Date.now() ? room.noiseTarget : null,
    alarm: Math.round(room.alarm), timeLeft: Math.ceil(room.timeLeft), messages: room.messages,
    waypoint: room.waypoint, result: room.result, resultCopy: room.resultCopy,
  };
}
function broadcast(room) {
  for (const [socket, player] of room.players) send(socket, teamView(room, player));
}
function fail(room, title, copy) {
  if (room.phase !== 'playing') return;
  room.phase = 'finished'; room.result = title; room.resultCopy = copy;
  room.resetAt = Date.now() + 1000;
  roomMessage(room, copy, 'system');
  broadcast(room);
}
function start(room) {
  if (room.players.size !== 2) return false;
  if (![...room.players.values()].some((player) => player.role === 'scout') || ![...room.players.values()].some((player) => player.role === 'runner')) return false;
  room.phase = 'playing'; room.timeLeft = ROUND_SECONDS; room.alarm = 0;
  room.runner = { ...SPAWN }; room.package = { ...PACKAGE_START }; room.hasPackage = false; room.hasKey = false; room.doorOpen = false;
  const route = GUARD_PATROLS[randomInt(0, GUARD_PATROLS.length - 1)].map((point) => ({ ...point }));
  const startPoint = route[0];
  room.guard = { ...startPoint, direction: 1, directionX: 1, directionY: 0, route, routeIndex: 1, moveAt: Date.now() + randomInt(450, 1100), mode: 'patrol' };
  room.camera = { ...CAMERA, facing: randomInt(0, 3), turnAt: Date.now() + randomInt(900, 2100), turnDelay: randomInt(1100, 2600), turnStep: Math.random() < .5 ? 1 : 3 };
  room.reveal = new Set(); room.waypoint = null; room.noiseTarget = null; room.result = ''; room.resultCopy = '';
  room.guardExposure = 0; room.spottedByCamera = false; room.spottedByGuard = false; room.alertStage = 0;
  room.lastMoveAt = 0; room.tickAt = Date.now();
  revealAround(room);
  roomMessage(room, 'The archive is live. The amber shutter blocks the package and exit wing. Find the keycard, unlock it with E, then get the package.', 'system');
  broadcast(room);
  return true;
}
function tick(room, now) {
  if (room.phase !== 'playing') return;
  const dt = Math.min(.25, (now - room.tickAt) / 1000); room.tickAt = now;
  room.timeLeft -= dt;
  if (now >= room.guard.moveAt) {
    const noise = room.noiseTarget && room.noiseTarget.until > now ? room.noiseTarget : null;
    const investigate = noise && distance(room.guard, noise) <= 8;
    room.guard.mode = investigate ? 'investigate' : 'patrol';
    if (investigate) {
      const step = nextStepToward(room, room.guard, noise);
      if (step) { room.guard.direction = step.x === room.guard.x ? room.guard.direction : Math.sign(step.x - room.guard.x); room.guard.x = step.x; room.guard.y = step.y; }
    } else {
      const target = room.guard.route[room.guard.routeIndex];
      if (target && room.guard.x === target.x && room.guard.y === target.y) room.guard.routeIndex = (room.guard.routeIndex + 1) % room.guard.route.length;
      const next = room.guard.route[room.guard.routeIndex];
      const step = next && nextStepToward(room, room.guard, next);
      if (step) {
        room.guard.directionX = Math.sign(step.x - room.guard.x);
        room.guard.directionY = Math.sign(step.y - room.guard.y);
        if (step.x !== room.guard.x) room.guard.direction = room.guard.directionX;
        room.guard.x = step.x; room.guard.y = step.y;
      }
    }
    room.guard.moveAt = now + (room.alertStage >= 2 ? randomInt(330, 490) : room.alertStage === 1 ? randomInt(450, 680) : randomInt(650, 1050));
  }
  if (now >= room.camera.turnAt) {
    if (Math.random() < .24) room.camera.turnStep = Math.random() < .5 ? 1 : 3;
    room.camera.facing = (room.camera.facing + room.camera.turnStep) % 4;
    room.camera.turnAt = now + (room.alertStage >= 2 ? randomInt(700, 1200) : room.alertStage === 1 ? randomInt(950, 1700) : room.camera.turnDelay);
    room.camera.turnDelay = randomInt(1100, 2600);
  }
  const spottedByGuard = guardSeesRunner(room);
  const spottedByCamera = cameraSeesRunner(room);
  room.spottedByCamera = spottedByCamera; room.spottedByGuard = spottedByGuard;
  room.guardExposure = spottedByGuard ? Math.min(1.5, room.guardExposure + dt) : Math.max(0, room.guardExposure - dt * 1.8);
  room.alarm = Math.max(0, Math.min(100, room.alarm + (spottedByGuard ? 26 : spottedByCamera ? 40 : -3) * dt));
  if (room.guardExposure >= 1.25) { fail(room, 'SPOTTED', 'The guard got a clear look. Break line of sight and try again.'); return; }
  const nextStage = room.alarm >= 70 ? 2 : room.alarm >= 35 ? 1 : 0;
  if (nextStage !== room.alertStage) {
    room.alertStage = nextStage;
    if (nextStage === 1) roomMessage(room, 'SECURITY ALERT: guard sight range increased and patrol is faster.', 'noise');
    if (nextStage === 2) roomMessage(room, 'LOCKDOWN: guard sight range increased again and the camera sweep is faster.', 'noise');
  }
  if (room.alarm >= 100) { fail(room, 'ALARM TRIGGERED', 'Security locked down the archive.'); return; }
  if (room.timeLeft <= 0) { fail(room, 'TIME UP', 'The archive closed before you escaped.'); return; }
  if (room.hasPackage && distance(room.runner, EXIT) < .5) {
    room.phase = 'finished'; room.result = 'CLEAN GETAWAY';
    room.resultCopy = `Package extracted with ${Math.ceil(room.timeLeft)} seconds left.`;
    roomMessage(room, room.resultCopy, 'system'); broadcast(room); return;
  }
  if (room.runner.x === room.package.x && room.runner.y === room.package.y && !room.hasPackage) {
    room.hasPackage = true; room.waypoint = null; roomMessage(room, 'Package secured. Get to the exit.', 'system');
  }
  if (room.noiseTarget && room.noiseTarget.until <= now) room.noiseTarget = null;
  revealAround(room);
  broadcast(room);
}
function moveRunner(room, socket, payload) {
  const player = room.players.get(socket);
  if (!player || player.role !== 'runner' || room.phase !== 'playing') return;
  const vector = DIRECTIONS[payload.direction];
  if (!vector) return;
  const now = Date.now(), sprinting = payload.sprint === true;
  const stepDelay = sprinting ? 170 : 260;
  if (now - room.lastMoveAt < stepDelay) return;
  room.lastMoveAt = now;
  const nx = room.runner.x + vector[0], ny = room.runner.y + vector[1];
  if (isWall(nx, ny, room)) { send(socket, { type: 'toast', text: BASE_MAP[ny]?.[nx] === 'D' ? 'Security shutter locked. Find the keycard.' : 'Wall. Try another route.' }); return; }
  room.runner = { x: nx, y: ny };
  if (sprinting) {
    room.alarm = Math.min(100, room.alarm + 3.5);
    room.noiseTarget = { x: nx, y: ny, until: now + 2600 };
    if (now - room.lastNoiseAt > 1200) { room.lastNoiseAt = now; roomMessage(room, 'Footsteps echo through the archive.', 'noise'); }
  }
  if (!room.hasKey && nx === KEYCARD.x && ny === KEYCARD.y) {
    room.hasKey = true; roomMessage(room, 'BLUE KEYCARD ACQUIRED. Go to the amber shutter at G5 and press E beside it.', 'system');
  }
  if (!room.hasPackage && nx === room.package.x && ny === room.package.y) {
    if (!room.doorOpen) { room.runner = { ...SPAWN }; send(socket, { type: 'toast', text: 'The archive is sealed. Get the blue keycard and unlock the amber shutter first.' }); revealAround(room); broadcast(room); return; }
    room.hasPackage = true; room.waypoint = null; roomMessage(room, 'Package secured. Get to the exit.', 'system');
  }
  if (room.hasPackage && nx === EXIT.x && ny === EXIT.y) {
    room.phase = 'finished'; room.result = 'CLEAN GETAWAY'; room.resultCopy = `Package extracted with ${Math.ceil(room.timeLeft)} seconds left.`;
    roomMessage(room, room.resultCopy, 'system');
  }
  revealAround(room);
  broadcast(room);
}
function interact(room, socket) {
  const player = room.players.get(socket);
  if (!player || player.role !== 'runner' || room.phase !== 'playing') return;
  if (room.doorOpen) { send(socket, { type: 'toast', text: 'The archive shutter is already open.' }); return; }
  if (Math.abs(room.runner.x - DOOR.x) + Math.abs(room.runner.y - DOOR.y) > 1) { send(socket, { type: 'toast', text: 'Move beside the locked shutter to use the keycard.' }); return; }
  if (!room.hasKey) { send(socket, { type: 'toast', text: 'Access denied. You need the blue keycard.' }); return; }
  room.doorOpen = true;
  roomMessage(room, 'Security shutter unlocked. Package route is open.', 'system');
  broadcast(room);
}
function handleMessage(socket, raw) {
  let message;
  try { message = JSON.parse(raw.toString()); } catch { return; }
  if (!message || typeof message.type !== 'string') return;
  let room = sockets.get(socket);
  if (message.type === 'create') {
    if (room) return;
    const role = message.role === 'runner' ? 'runner' : 'scout';
    room = makeRoom(socket, message.name, role);
    send(socket, { type: 'joined', code: room.code, role }); broadcast(room); return;
  }
  if (message.type === 'join') {
    if (room) return;
    const roomCode = String(message.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    const target = rooms.get(roomCode);
    if (!target) { send(socket, { type: 'error', text: 'Room not found. Check the code and try again.' }); return; }
    if (target.phase !== 'lobby' || target.players.size >= 2) { send(socket, { type: 'error', text: 'That room is already full or in a run.' }); return; }
    let role = message.role === 'runner' ? 'runner' : 'scout';
    const used = [...target.players.values()].map((p) => p.role);
    if (used.includes(role)) role = role === 'scout' ? 'runner' : 'scout';
    addPlayer(target, socket, message.name, role, false);
    roomMessage(target, `${playerName(message.name)} joined as ${role}.`, 'system');
    send(socket, { type: 'joined', code: target.code, role }); broadcast(target); return;
  }
  if (!room) return;
  const player = room.players.get(socket);
  if (message.type === 'start' && player?.host) { if (!start(room)) send(socket, { type: 'error', text: 'Need one Scout and one Runner to start.' }); return; }
  if (message.type === 'move') { moveRunner(room, socket, message); return; }
  if (message.type === 'interact') { interact(room, socket); return; }
  if (message.type === 'chat') {
    const text = String(message.text || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 90);
    if (!text || !player) return;
    roomMessage(room, text, 'chat', player.name); broadcast(room); return;
  }
  if (message.type === 'ping') {
    if (!player || player.role !== 'scout') return;
    const text = String(message.text || 'GO').toUpperCase().slice(0, 24);
    const x = Number.isInteger(message.x) && message.x >= 0 && message.x < WIDTH ? message.x : null;
    const y = Number.isInteger(message.y) && message.y >= 0 && message.y < HEIGHT ? message.y : null;
    room.waypoint = x !== null && y !== null ? { x, y, text } : null;
    roomMessage(room, text, 'ping', player.name); broadcast(room); return;
  }
  if (message.type === 'restart' && room.phase === 'finished' && player?.host) { start(room); return; }
  if (message.type === 'leave') { socket.close(1000, 'left'); }
}

const server = createServer((request, response) => {
  if (existsSync(DIST_DIR)) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { response.writeHead(400); response.end('Bad request'); return; }
    const requestedFile = resolve(DIST_DIR, `.${pathname}`);
    const safeFile = requestedFile.startsWith(`${DIST_DIR}${sep}`) || requestedFile === resolve(DIST_DIR, 'index.html');
    const file = safeFile && existsSync(requestedFile) && statSync(requestedFile).isFile() ? requestedFile : resolve(DIST_DIR, 'index.html');
    response.writeHead(200, { 'content-type': MIME_TYPES[extname(file)] || 'application/octet-stream', 'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable' });
    createReadStream(file).pipe(response);
    return;
  }
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('Game websocket server is running. Open the Vite page to play.');
});
const wss = new WebSocketServer({ server, maxPayload: 2048, perMessageDeflate: false });
attachRiverRooms(wss);
wss.on('connection', (socket) => {
  send(socket, { type: 'hello', text: 'Connected to the game server.' });
  socket.on('message', (raw) => handleMessage(socket, raw));
  socket.on('close', () => {
    const room = sockets.get(socket); sockets.delete(socket);
    if (!room) return;
    const player = room.players.get(socket); room.players.delete(socket);
    if (!room.players.size) rooms.delete(room.code);
    else {
      roomMessage(room, `${player?.name || 'A player'} left the room.`, 'system');
      if (room.phase === 'playing') { room.phase = 'lobby'; room.hasPackage = false; room.result = ''; }
      broadcast(room);
    }
  });
});
setInterval(() => { const now = Date.now(); for (const room of rooms.values()) tick(room, now); }, 100);
server.listen(PORT, '0.0.0.0', () => console.log(`Relay Heist server listening on port ${PORT}`));
