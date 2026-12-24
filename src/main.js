import './style.css';

const $ = (id) => document.getElementById(id);
const screens = { home: $('home'), lobby: $('lobby'), game: $('game') };
const canvas = $('map-canvas');
const ctx = canvas.getContext('2d');
const CELL = 58, GRID_W = 14, GRID_H = 9, BASE_W = CELL * GRID_W, BASE_H = CELL * GRID_H;
const DIR_NAMES = ['N', 'E', 'S', 'W'];
let socket, activeCode = '', myRole = '', myName = '', isHost = false, current = null;
let moveTimer = null, held = new Set(), lastMessages = '';
let toastTimer = 0;

function showScreen(name) {
  Object.entries(screens).forEach(([key, node]) => node.classList.toggle('hidden', key !== name));
}
function wsUrl() {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const devPort = location.port === '5174' ? ':2567' : '';
  return `${scheme}//${location.hostname || 'localhost'}${devPort}`;
}
function connect() {
  socket = new WebSocket(wsUrl());
  socket.addEventListener('open', () => {
    const error = $('home-error');
    if (error.textContent.includes('server')) error.textContent = '';
  });
  socket.addEventListener('message', (event) => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === 'joined') {
      activeCode = data.code; myRole = data.role;
      $('lobby-code').textContent = activeCode; $('game-code').textContent = activeCode;
      $('lobby-status').textContent = 'Room created. Send the code to your partner.';
      showScreen('lobby'); return;
    }
    if (data.type === 'state') { current = data; activeCode = data.roomCode; myRole = data.role; isHost = data.host; applyState(data); return; }
    if (data.type === 'error') { setError(data.text); return; }
    if (data.type === 'toast') { toast(data.text); }
  });
  socket.addEventListener('close', () => {
    stopMoveLoop();
    if (activeCode) { setError('Connection to the game server was lost. Reconnect and rejoin the room.'); activeCode = ''; }
  });
  socket.addEventListener('error', () => {
    if (!activeCode) setError('Could not reach the local game server. Run npm start in the project folder.');
  });
}
function send(payload) { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload)); }
function setError(text) { $('home-error').textContent = text; }
function toast(text) {
  const node = $('game-toast'); node.textContent = text; node.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.add('hidden'), 1800);
}
function cleanName() { return $('nickname').value.trim().slice(0, 18) || 'Partner'; }
function waitForSocket(action) {
  if (socket?.readyState === WebSocket.OPEN) { action(); return; }
  setError('Connecting to the local game server…');
  if (!socket || socket.readyState === WebSocket.CLOSED) connect();
  const started = Date.now();
  const check = setInterval(() => {
    if (socket?.readyState === WebSocket.OPEN) { clearInterval(check); action(); }
    else if (Date.now() - started > 6000) { clearInterval(check); setError('Server is not available. Start the app with npm start.'); }
  }, 100);
}

$('role').addEventListener('change', () => {
  if (['Scout', 'Runner'].includes($('nickname').value)) $('nickname').value = $('role').value === 'scout' ? 'Scout' : 'Runner';
});
$('create-room').addEventListener('click', () => waitForSocket(() => {
  myName = cleanName(); send({ type: 'create', name: myName, role: $('role').value });
}));
$('join-room').addEventListener('click', () => {
  const roomCode = $('room-code').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  if (roomCode.length !== 5) { setError('Enter the five-character room code first.'); return; }
  waitForSocket(() => { myName = cleanName(); send({ type: 'join', code: roomCode, name: myName, role: $('role').value }); });
});
$('room-code').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); });
$('start-mission').addEventListener('click', () => send({ type: 'start' }));
$('copy-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(activeCode); $('copy-code').textContent = 'COPIED'; setTimeout(() => $('copy-code').textContent = 'COPY CODE', 1200); }
  catch { toast(`Room code: ${activeCode}`); }
});
$('leave-lobby').addEventListener('click', leaveRoom);
$('leave-game').addEventListener('click', leaveRoom);
function leaveRoom() {
  if (socket?.readyState === WebSocket.OPEN) send({ type: 'leave' });
  stopMoveLoop(); activeCode = ''; current = null; showScreen('home'); setError(''); connect();
}
$('play-again').addEventListener('click', () => send({ type: 'restart' }));
$('back-home').addEventListener('click', leaveRoom);
$('chat-form').addEventListener('submit', (event) => {
  event.preventDefault(); const input = $('chat-input'); const text = input.value.trim();
  if (!text) return; send({ type: 'chat', text }); input.value = '';
});
document.querySelectorAll('[data-ping]').forEach((button) => button.addEventListener('click', () => send({ type: 'ping', text: button.dataset.ping })));
canvas.addEventListener('click', (event) => {
  if (myRole !== 'scout' || !current || current.phase !== 'playing') return;
  const rect = canvas.getBoundingClientRect(); const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
  const x = Math.floor(((event.clientX - rect.left) * sx) / (canvas.width / (GRID_W * CELL)) / CELL);
  const y = Math.floor(((event.clientY - rect.top) * sy) / (canvas.height / (GRID_H * CELL)) / CELL);
  if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return;
  send({ type: 'ping', text: 'WAYPOINT', x, y });
});

function applyState(state) {
  if (state.phase === 'lobby') {
    stopMoveLoop(); showScreen('lobby'); renderLobby(state); return;
  }
  showScreen('game'); renderGame(state);
  $('result-overlay').classList.toggle('hidden', state.phase !== 'finished');
  if (state.phase === 'finished') {
    $('result-title').textContent = state.result || 'RUN COMPLETE';
    $('result-copy').textContent = state.resultCopy || 'The operation is over.';
    $('play-again').disabled = !isHost;
    $('play-again').textContent = isHost ? 'RUN IT AGAIN  ↗' : 'WAIT FOR SCOUT';
  }
}
function renderLobby(state) {
  $('lobby-code').textContent = state.roomCode; $('start-mission').disabled = !state.host || state.players.length !== 2;
  $('lobby-status').textContent = state.players.length < 2 ? 'Waiting for your partner to join…' : state.host ? 'Both roles are ready. Start when you are.' : 'Partner is here. Waiting for Scout to start…';
  const slots = ['scout', 'runner'].map((role) => {
    const player = state.players.find((entry) => entry.role === role);
    const label = role === 'scout' ? 'SCOUT' : 'RUNNER';
    return `<article class="slot"><div class="slot-top"><span>${label}</span><span>${player ? 'CONNECTED' : 'OPEN SLOT'}</span></div><div class="${player ? 'slot-name' : 'slot-empty'}">${player ? `<strong>${escapeHtml(player.name)}</strong>` : 'Waiting for player…'}</div></article>`;
  }).join('');
  $('slot-list').innerHTML = slots;
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

function renderGame(state) {
  $('game-code').textContent = state.roomCode;
  $('role-label').textContent = state.role === 'scout' ? 'SCOUT VIEW' : 'RUNNER VIEW';
  $('role-symbol').textContent = state.role === 'scout' ? '⌖' : '↗';
  $('role-symbol').classList.toggle('runner', state.role === 'runner');
  const self = state.players.find((player) => player.role === state.role);
  $('player-name').textContent = self?.name || myName;
  $('map-view-title').textContent = state.role === 'scout' ? 'SCOUT · FULL FLOOR PLAN' : 'RUNNER · LOCAL VISIBILITY';
  $('map-subtitle').textContent = state.role === 'scout' ? 'LIVE POSITIONS · HAZARD ROUTES' : 'FOG OF WAR · MOVE WITH ARROW KEYS';
  $('map-hint').textContent = state.role === 'scout' ? 'CLICK A TILE TO SEND A WAYPOINT' : 'ARROWS MOVE · E USE KEYCARD · SHIFT SPRINTS';
  $('scout-tools').classList.toggle('hidden', state.role !== 'scout');
  $('role-instructions').classList.toggle('runner', state.role === 'runner');
  $('role-instructions').textContent = state.role === 'scout'
    ? 'Bright red tiles are inside the guard’s actual sight. Blue tiles are in the camera’s view. Call a safe route and mark waypoints.'
    : 'Get the blue keycard, then stand beside the bright amber shutter and press E. The archive and exit are sealed until it opens.';
  $('step-key').classList.toggle('done', state.hasKey);
  $('step-door').classList.toggle('done', state.doorOpen === true);
  $('step-package').classList.toggle('done', state.hasPackage);
  $('step-exit').classList.toggle('done', state.phase === 'finished' && state.result === 'CLEAN GETAWAY');
  $('objective-text').textContent = state.hasPackage ? 'Package secured' : state.doorOpen ? 'Collect the archive package' : state.hasKey ? 'Use E beside the amber shutter' : 'Find the keycard first';
  const seconds = Math.max(0, state.timeLeft);
  $('clock').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  $('phase-label').textContent = state.phase === 'finished' ? 'OPERATION CLOSED' : state.spottedByGuard ? 'GUARD HAS EYES ON YOU' : state.spottedByCamera ? 'IN CAMERA SIGHTLINE' : state.hasPackage ? 'PACKAGE IN HAND' : 'LIVE OPERATION';
  $('alarm-text').textContent = state.alarm < 35 ? 'LOW' : state.alarm < 70 ? 'RISING' : 'CRITICAL';
  $('alarm-text').classList.toggle('warn', state.alarm >= 60);
  $('alarm-fill').style.width = `${state.alarm}%`; $('alarm-fill').classList.toggle('warn', state.alarm >= 60);
  $('alarm-dot').classList.toggle('warn', state.alarm >= 60);
  $('alarm-hint').textContent = state.spottedByGuard ? 'Guard has a clear view. Guard range grows as alert rises.' : state.spottedByCamera ? 'Camera tagged you. Alert keeps rising after you leave its view.' : state.alarm >= 70 ? 'LOCKDOWN — guard sees farther and camera sweeps faster.' : state.alarm >= 35 ? 'Guard sees farther and patrol speeds up.' : 'Sprint noise draws the guard. Camera sightings build lasting alert.';
  $('objective-text').classList.toggle('package-secured', state.hasPackage);
  renderPlayers(state.players); renderMessages(state.messages, state.role);
  $('start-mission').disabled = true;
  drawMap(state);
}
function renderPlayers(players) {
  $('player-list').innerHTML = ['scout', 'runner'].map((role) => {
    const p = players.find((item) => item.role === role);
    return `<div class="player-row"><i class="p-dot ${role}"></i>${p ? escapeHtml(p.name) : 'Waiting…'}<small>${role.toUpperCase()}</small></div>`;
  }).join('');
}
function renderMessages(messages, role) {
  const signature = `${role}|${messages.map((m) => m.id).join(',')}`;
  if (signature === lastMessages) return;
  lastMessages = signature;
  const list = $('message-list'); list.replaceChildren();
  for (const message of messages.slice(-10)) {
    const bubble = document.createElement('div');
    bubble.className = `message ${message.kind || 'chat'}${message.from && message.from === myName ? ' self' : ''}`;
    bubble.textContent = message.text;
    if (message.from) { const meta = document.createElement('span'); meta.className = 'message-meta'; meta.textContent = message.from; bubble.appendChild(meta); }
    list.appendChild(bubble);
  }
  list.scrollTop = list.scrollHeight;
}

function drawMap(state) {
  const wrapper = canvas.parentElement; const rect = wrapper.getBoundingClientRect();
  const scale = Math.min((rect.width - 16) / BASE_W, (rect.height - 16) / BASE_H);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = BASE_W * scale, cssH = BASE_H * scale;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`;
  }
  ctx.setTransform(canvas.width / BASE_W, 0, 0, canvas.height / BASE_H, 0, 0);
  ctx.clearRect(0, 0, BASE_W, BASE_H);
  ctx.fillStyle = '#101817'; ctx.fillRect(0, 0, BASE_W, BASE_H);
  const tiles = new Map((state.tiles || []).map((tile) => [`${tile.x},${tile.y}`, tile]));
  const scout = state.role === 'scout';
  for (let y = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++) {
    const tile = tiles.get(`${x},${y}`), px = x * CELL, py = y * CELL;
    if (!tile) {
      ctx.fillStyle = '#111a18'; ctx.fillRect(px, py, CELL, CELL);
      ctx.strokeStyle = '#ffffff08'; ctx.strokeRect(px, py, CELL, CELL); continue;
    }
    if (tile.wall) {
      ctx.fillStyle = tile.visible ? '#34403d' : '#25302d'; ctx.fillRect(px, py, CELL, CELL);
      ctx.fillStyle = tile.visible ? '#48544e' : '#303b36'; ctx.fillRect(px + 3, py + 3, CELL - 6, 5);
      ctx.fillStyle = tile.visible ? '#232c29' : '#1d2623'; ctx.fillRect(px + 3, py + 8, CELL - 6, CELL - 11);
      ctx.strokeStyle = '#0c1211'; ctx.lineWidth = 2; ctx.strokeRect(px + 1, py + 1, CELL - 2, CELL - 2);
      if (tile.visible && ((x * 7 + y * 11) % 5 === 0)) {
        ctx.strokeStyle = '#9c8159'; ctx.lineWidth = 2; ctx.strokeRect(px + 14, py + 15, CELL - 28, CELL - 28);
        ctx.beginPath(); ctx.moveTo(px + 14, py + 15); ctx.lineTo(px + CELL - 14, py + CELL - 14); ctx.moveTo(px + CELL - 14, py + 15); ctx.lineTo(px + 14, py + CELL - 14); ctx.stroke();
      }
    } else {
      ctx.fillStyle = tile.visible ? ((x + y) % 2 ? '#d7d8cb' : '#e3e1d5') : '#27312d'; ctx.fillRect(px, py, CELL, CELL);
      ctx.strokeStyle = tile.visible ? '#53615924' : '#83938b11'; ctx.lineWidth = 1; ctx.strokeRect(px, py, CELL, CELL);
      if (tile.visible && (x + y) % 3 === 0) { ctx.fillStyle = '#87908712'; ctx.fillRect(px + 3, py + CELL - 7, CELL - 6, 2); }
      if (!tile.visible) { ctx.fillStyle = '#111a1870'; ctx.fillRect(px, py, CELL, CELL); }
    }
  }
  drawSightTiles(state.guardSight, '#ff4d4d', '#ff7779');
  drawSightTiles(state.cameraSight, '#4c8dff', '#79b0ff');
  drawExit(state.exit, tiles);
  if (scout && state.guardPatrol) drawPatrol(state.guardPatrol);
  if (state.door) drawDoor(state.door);
  if (state.camera) drawCamera(state.camera, scout);
  if (state.guard) drawGuard(state.guard, scout);
  if (state.keycard) drawKeycard(state.keycard);
  if (state.package) drawPackage(state.package);
  if (state.noiseTarget && scout) drawNoise(state.noiseTarget);
  const runner = scout ? state.runner : state.runnerHere;
  if (runner) drawRunner(runner);
  if (state.waypoint) drawWaypoint(state.waypoint);
  for (let x = 0; x < GRID_W; x++) {
    ctx.fillStyle = '#8f9e95'; ctx.font = '8px monospace'; ctx.textAlign = 'center'; ctx.fillText(String.fromCharCode(65 + x), x * CELL + CELL / 2, 10);
  }
}
function drawExit(pos, tiles) {
  if (!pos || !tiles.has(`${pos.x},${pos.y}`)) return;
  const px = pos.x * CELL, py = pos.y * CELL;
  ctx.fillStyle = '#86ebc725'; ctx.fillRect(px + 5, py + 5, CELL - 10, CELL - 10);
  ctx.strokeStyle = '#55d9a9'; ctx.lineWidth = 2; ctx.strokeRect(px + 6, py + 6, CELL - 12, CELL - 12);
  ctx.fillStyle = '#218b68'; ctx.font = '700 8px monospace'; ctx.textAlign = 'center'; ctx.fillText('EXIT', px + CELL / 2, py + CELL / 2 + 3);
}
function drawPatrol(patrol) {
  if (!patrol.route?.length) return;
  ctx.save(); ctx.setLineDash([4, 5]); ctx.strokeStyle = '#ff7769b8'; ctx.lineWidth = 2; ctx.beginPath();
  patrol.route.forEach((point, index) => { const x = point.x * CELL + CELL / 2, y = point.y * CELL + CELL / 2; if (!index) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  const first = patrol.route[0]; ctx.lineTo(first.x * CELL + CELL / 2, first.y * CELL + CELL / 2); ctx.stroke(); ctx.setLineDash([]); ctx.restore();
}
function drawSightTiles(cells, color, stroke) {
  if (!cells?.length) return;
  ctx.save();
  for (const { x, y } of cells) {
    const px = x * CELL, py = y * CELL;
    ctx.fillStyle = `${color}35`; ctx.fillRect(px + 2, py + 2, CELL - 4, CELL - 4);
    ctx.strokeStyle = `${stroke}df`; ctx.lineWidth = 2; ctx.strokeRect(px + 3, py + 3, CELL - 6, CELL - 6);
  }
  ctx.restore();
}
function drawDoor(door) {
  const px = door.x * CELL, py = door.y * CELL;
  ctx.save();
  ctx.fillStyle = door.open ? '#42f0b855' : '#ff8a1f9c'; ctx.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
  ctx.strokeStyle = door.open ? '#55d9a9' : '#ffb34a'; ctx.lineWidth = 4;
  if (door.open) {
    ctx.strokeRect(px + 7, py + 7, 8, CELL - 14); ctx.strokeRect(px + CELL - 15, py + 7, 8, CELL - 14);
  } else {
    ctx.shadowColor = '#ff8a1f'; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.moveTo(px + 5, py + 9); ctx.lineTo(px + CELL - 5, py + 9); ctx.moveTo(px + 5, py + CELL - 9); ctx.lineTo(px + CELL - 5, py + CELL - 9); ctx.moveTo(px + 10, py + 9); ctx.lineTo(px + 10, py + CELL - 9); ctx.moveTo(px + CELL / 2, py + 9); ctx.lineTo(px + CELL / 2, py + CELL - 9); ctx.moveTo(px + CELL - 10, py + 9); ctx.lineTo(px + CELL - 10, py + CELL - 9); ctx.stroke();
    ctx.shadowBlur = 0; ctx.fillStyle = '#321d0c'; ctx.fillRect(px + 4, py + CELL / 2 - 9, CELL - 8, 18);
    ctx.fillStyle = '#fff2d4'; ctx.font = '900 9px monospace'; ctx.textAlign = 'center'; ctx.fillText('LOCKED', px + CELL / 2, py + CELL / 2 - 1);
    ctx.font = '700 7px monospace'; ctx.fillText('E + CARD', px + CELL / 2, py + CELL / 2 + 8);
  }
  ctx.restore();
}
function drawKeycard(pos) {
  const x = pos.x * CELL + CELL / 2, y = pos.y * CELL + CELL / 2;
  ctx.save(); ctx.translate(x, y); ctx.rotate(-.16); ctx.shadowColor = '#74aaff'; ctx.shadowBlur = 13;
  ctx.fillStyle = '#79adff'; ctx.strokeStyle = '#344e74'; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(-14, -10, 28, 20, 4); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#eaf4ff'; ctx.fillRect(-8, -4, 9, 3); ctx.fillRect(-8, 2, 17, 2); ctx.restore();
}
function drawNoise(noise) {
  const x = noise.x * CELL + CELL / 2, y = noise.y * CELL + CELL / 2;
  ctx.save(); ctx.strokeStyle = '#e8f567b8'; ctx.lineWidth = 2; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#e8f567'; ctx.font = '700 7px monospace'; ctx.textAlign = 'center'; ctx.fillText('NOISE', x, y - 19); ctx.restore();
}
function drawCamera(camera, scout) {
  const cx = camera.x * CELL + CELL / 2, cy = camera.y * CELL + CELL / 2;
  const angles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI], angle = angles[camera.facing] ?? -Math.PI / 2;
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(angle); ctx.fillStyle = '#6ea6ff'; ctx.strokeStyle = '#18222c'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(-9, -7, 18, 14, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#d7e9ff'; ctx.fillRect(2, -3, 8, 6); ctx.restore();
}
function drawGuard(guard, scout) {
  const x = guard.x * CELL + CELL / 2, y = guard.y * CELL + CELL / 2;
  ctx.save(); ctx.translate(x, y); ctx.fillStyle = '#ff7769'; ctx.strokeStyle = '#712f32'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#48272b'; ctx.beginPath(); ctx.arc(0, -1, 6, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#ffe2d9'; ctx.fillRect(guard.direction > 0 ? 1 : -7, -2, 5, 3);
  if (guard.mode === 'investigate') { ctx.fillStyle = '#fff0b8'; ctx.font = '700 11px monospace'; ctx.textAlign = 'center'; ctx.fillText('!', 0, -19); }
  if (guard.exposure > 0) { ctx.fillStyle = '#422a2a'; ctx.fillRect(-15, 18, 30, 4); ctx.fillStyle = '#ff7769'; ctx.fillRect(-15, 18, 30 * guard.exposure, 4); }
  ctx.restore();
}
function drawPackage(pos) {
  const cx = pos.x * CELL + CELL / 2, cy = pos.y * CELL + CELL / 2;
  ctx.save(); ctx.translate(cx, cy); ctx.shadowColor = '#e8f567'; ctx.shadowBlur = 14;
  ctx.fillStyle = '#e8f567'; ctx.strokeStyle = '#675d27'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, -16); ctx.lineTo(15, -7); ctx.lineTo(0, 2); ctx.lineTo(-15, -7); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#c9d449'; ctx.beginPath(); ctx.moveTo(-15, -7); ctx.lineTo(0, 2); ctx.lineTo(0, 18); ctx.lineTo(-15, 9); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#f5ff9b'; ctx.beginPath(); ctx.moveTo(15, -7); ctx.lineTo(0, 2); ctx.lineTo(0, 18); ctx.lineTo(15, 9); ctx.closePath(); ctx.fill(); ctx.restore();
}
function drawRunner(pos) {
  const x = pos.x * CELL + CELL / 2, y = pos.y * CELL + CELL / 2;
  ctx.save(); ctx.translate(x, y); ctx.shadowColor = '#54efbc'; ctx.shadowBlur = 13;
  ctx.fillStyle = '#16231f'; ctx.beginPath(); ctx.ellipse(0, 6, 17, 16, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#86ebc7'; ctx.strokeStyle = '#1a604e'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#14221d'; ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#14382e'; ctx.font = '700 8px monospace'; ctx.textAlign = 'center'; ctx.fillText('R', 0, 3); ctx.restore();
}
function drawWaypoint(point) {
  const x = point.x * CELL + CELL / 2, y = point.y * CELL + CELL / 2;
  ctx.save(); ctx.strokeStyle = '#e8f567'; ctx.lineWidth = 3; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.arc(x, y, 17, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#e8f567'; ctx.font = '700 7px monospace'; ctx.textAlign = 'center'; ctx.fillText('GO', x, y + 3); ctx.restore();
}
function resizeMap() { if (current) drawMap(current); }
window.addEventListener('resize', resizeMap);

function stopMoveLoop() { if (moveTimer) clearInterval(moveTimer); moveTimer = null; held.clear(); }
function moveOnce() {
  if (!current || current.phase !== 'playing' || myRole !== 'runner') return;
  const direction = ['arrowup', 'arrowright', 'arrowdown', 'arrowleft'].find((key) => held.has(key));
  if (direction) send({ type: 'move', direction: direction.slice(5), sprint: held.has('shift') });
}
function setMoveLoop() {
  if (moveTimer) clearInterval(moveTimer);
  moveOnce();
  moveTimer = setInterval(moveOnce, held.has('shift') ? 180 : 270);
}
window.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return;
  if (myRole !== 'runner' || !current || current.phase !== 'playing') return;
  if (key === 'e') { event.preventDefault(); send({ type: 'interact' }); return; }
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
  if (key.startsWith('arrow')) { held.add(key); if (!moveTimer) setMoveLoop(); }
  if (key === 'shift') { held.add(key); if (moveTimer) setMoveLoop(); }
});
window.addEventListener('keyup', (event) => {
  const key = event.key.toLowerCase();
  held.delete(key);
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key) && !['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].some((item) => held.has(item))) stopMoveLoop();
  if (key === 'shift' && moveTimer) setMoveLoop();
});
window.addEventListener('blur', stopMoveLoop);

connect();
