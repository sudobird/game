import Phaser from 'phaser';
import { COURSE } from '../shared/course.js';
import './style.css';

const COLORS = [0x80ebc5, 0xd8ef65, 0x83c9ff, 0xffa36c, 0xd5a0ff, 0xff7f9f];
const ARROW_KEYS = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'];
const KEY_LABELS = { ArrowLeft: '← LEFT', ArrowUp: '↑ UP', ArrowRight: '→ RIGHT', ArrowDown: '↓ DOWN' };
const $ = (id) => document.getElementById(id);
const colorHex = (index) => `#${COLORS[index % COLORS.length].toString(16).padStart(6, '0')}`;
const formatClock = (seconds) => {
  const rounded = Math.max(0, Math.floor(seconds));
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
};
let game;
let sceneRef;
let socket;
let myPlayerId = null;
let roomState = null;
let latestGameState = null;
let adminDraft = [];
const pressedThrusters = new Set();

function safeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function socketUrl() {
  const localDev = ['5173', '5174'].includes(location.port);
  const host = localDev ? `${location.hostname}:2567` : location.host;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${host}`;
}

function connectSocket() {
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(socket);
  if (socket?.readyState === WebSocket.CONNECTING) return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(socket), { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket = new WebSocket(socketUrl());
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(socket), { once: true });
    socket.addEventListener('error', reject, { once: true });
    socket.addEventListener('message', (event) => handleSocketMessage(event));
    socket.addEventListener('close', () => {
      releasePressed();
      if (roomState) returnToEntry('Connection closed. Create or join the room again.');
    });
  });
}

function sendSocket(payload) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

function showEntry(message = '') {
  $('start-overlay').classList.remove('hidden');
  $('lobby-overlay').classList.add('hidden');
  $('finish-overlay').classList.add('hidden');
  $('entry-error').textContent = message;
}

function returnToEntry(message = '') {
  roomState = null;
  myPlayerId = null;
  latestGameState = null;
  if (game?.scene.isActive('RiverScene')) game.scene.stop('RiverScene');
  showEntry(message);
}

function enterLobby() {
  $('start-overlay').classList.add('hidden');
  $('lobby-overlay').classList.remove('hidden');
  $('finish-overlay').classList.add('hidden');
}

function currentPlayerName() {
  return $('player-name').value.trim() || 'River crew';
}

async function createRoom() {
  $('entry-error').textContent = '';
  try {
    await connectSocket();
    sendSocket({ type: 'raft:create', name: currentPlayerName() });
  } catch {
    $('entry-error').textContent = 'Could not reach the game server. Try again in a moment.';
  }
}

async function joinRoom() {
  $('entry-error').textContent = '';
  const code = $('room-code-input').value.trim().toUpperCase();
  if (code.length < 5) { $('entry-error').textContent = 'Enter the room code from your invite.'; return; }
  try {
    await connectSocket();
    sendSocket({ type: 'raft:join', code, name: currentPlayerName() });
  } catch {
    $('entry-error').textContent = 'Could not reach the game server. Try again in a moment.';
  }
}

function handleSocketMessage(event) {
  let message;
  try { message = JSON.parse(event.data); } catch { return; }
  if (message.type === 'raft:joined') {
    myPlayerId = message.playerId;
    adminDraft = [];
    $('room-error').textContent = '';
    return;
  }
  if (message.type === 'raft:error') {
    if (roomState) $('room-error').textContent = message.text;
    else $('entry-error').textContent = message.text;
    return;
  }
  if (message.type === 'raft:closed') {
    returnToEntry(message.text || 'Room closed.');
    return;
  }
  if (message.type !== 'raft:state') return;
  const previousPhase = roomState?.phase;
  roomState = message.room;
  latestGameState = message.game;
  if (previousPhase === 'running' && roomState.phase !== 'running') releasePressed();
  if (previousPhase === undefined || previousPhase !== roomState.phase) $('room-error').textContent = '';
  if (roomState.phase === 'running' && latestGameState) {
    $('start-overlay').classList.add('hidden');
    $('lobby-overlay').classList.add('hidden');
    $('finish-overlay').classList.add('hidden');
    $('reset-button').classList.toggle('hidden', roomState.adminId !== myPlayerId);
    $('reset-button').textContent = 'END RACE';
    if (!game.scene.isActive('RiverScene')) game.scene.start('RiverScene', { crewSize: roomState.thrusters.length });
    else sceneRef?.setState(latestGameState);
  } else if (roomState.phase === 'finished' && latestGameState) {
    $('start-overlay').classList.add('hidden');
    $('lobby-overlay').classList.add('hidden');
    $('reset-button').classList.add('hidden');
    if (!game.scene.isActive('RiverScene')) game.scene.start('RiverScene', { crewSize: roomState.thrusters.length });
    sceneRef?.setState(latestGameState);
    $('finish-title').innerHTML = latestGameState.status === 'finished' ? 'Run<br /><em>complete.</em>' : latestGameState.status === 'timedout' ? 'Time<br /><em>is up.</em>' : 'Raft<br /><em>wrecked.</em>';
    $('finish-copy').textContent = latestGameState.status === 'finished'
      ? `Finished in ${formatClock(latestGameState.elapsed)} with ${formatClock(latestGameState.timeLeft)} left on the ${formatClock(latestGameState.timeLimit)} clock.`
      : latestGameState.status === 'timedout'
        ? `The clock ran out after ${formatClock(latestGameState.elapsed)}. Reset the crew and try a quicker route.`
        : `The run ended after ${formatClock(latestGameState.elapsed)}. The raft hit a rock or drifted fully into a marked side pit.`;
    $('again-button').classList.toggle('hidden', roomState.adminId !== myPlayerId);
    $('finish-overlay').classList.remove('hidden');
  } else {
    enterLobby();
    renderLobby();
    $('finish-overlay').classList.add('hidden');
    if (game.scene.isActive('RiverScene')) game.scene.stop('RiverScene');
  }
}

function playerNameById(id) {
  return roomState?.players.find((player) => player.id === id)?.name || '';
}

function renderLobby() {
  if (!roomState) return;
  $('room-code-label').textContent = roomState.code;
  const invite = `${location.origin}${location.pathname}?room=${roomState.code}`;
  $('invite-link').textContent = invite;
  $('room-players').innerHTML = roomState.players.map((player) => {
    const count = roomState.thrusters.filter((thruster) => thruster.ownerId === player.id).length;
    const label = player.admin ? 'ADMIN' : count ? `${count} THRUSTER${count === 1 ? '' : 'S'}` : 'CONNECTED';
    return `<div class="room-player"><span>${safeText(player.name)}</span><small>${label}</small></div>`;
  }).join('');
  const isAdmin = roomState.adminId === myPlayerId;
  $('reset-button').classList.toggle('hidden', !isAdmin || roomState.phase !== 'running');
  $('reset-button').textContent = 'END RACE';
  $('admin-controls').classList.toggle('hidden', !isAdmin);
  $('waiting-panel').classList.toggle('hidden', isAdmin);
  if (isAdmin) {
    if (!adminDraft.length || adminDraft.length !== roomState.thrusters.length) adminDraft = roomState.thrusters.map((thruster) => ({ ...thruster }));
    $('thruster-count').value = String(adminDraft.length);
    $('flow-mode').value = roomState.settings?.flowMode || 'full';
    $('time-limit').value = String(roomState.settings?.timeLimit || 180);
    renderThrusterConfig();
    $('start-race').disabled = roomState.phase !== 'lobby';
    $('start-race').innerHTML = roomState.phase === 'finished' ? 'RESTART RACE <span>↗</span>' : 'START RACE <span>↗</span>';
  } else {
    const assignments = roomState.thrusters.filter((thruster) => thruster.ownerId === myPlayerId);
    $('my-assignments').innerHTML = assignments.length ? assignments.map((thruster) => {
      const index = roomState.thrusters.indexOf(thruster);
      return `<div class="assignment-row"><i class="thruster-swatch" style="background:${colorHex(index)};color:${colorHex(index)}"></i>${safeText(thruster.name)} · ${KEY_LABELS[thruster.key] || 'KEY NOT SET'}</div>`;
    }).join('') : '<div class="assignment-row">No thrusters assigned yet.</div>';
  }
  drawCoursePreview($('course-preview'));
}

function renderThrusterConfig() {
  const keyOptions = (selected) => `<option value="">CHOOSE</option>${ARROW_KEYS.map((key) => `<option value="${key}" ${selected === key ? 'selected' : ''}>${KEY_LABELS[key]}</option>`).join('')}`;
  $('thruster-config').innerHTML = adminDraft.map((thruster, index) => `<div class="config-row" data-index="${index}"><label class="name-field"><i class="thruster-swatch" style="background:${colorHex(index)};color:${colorHex(index)}"></i><input class="thruster-name" maxlength="24" value="${safeText(thruster.name)}" aria-label="Thruster ${index + 1} name" /></label><select class="thruster-owner" aria-label="Thruster ${index + 1} player"><option value="">UNASSIGNED</option>${roomState.players.map((player) => `<option value="${player.id}" ${thruster.ownerId === player.id ? 'selected' : ''}>${safeText(player.name)}</option>`).join('')}</select><select class="thruster-key" aria-label="Thruster ${index + 1} arrow key">${keyOptions(thruster.key)}</select></div>`).join('');
  $('thruster-config').querySelectorAll('.config-row').forEach((row) => {
    const index = Number(row.dataset.index);
    row.querySelector('.thruster-name').addEventListener('change', (event) => { adminDraft[index].name = event.target.value.trim() || `Thruster ${index + 1}`; sendConfiguration(); });
    row.querySelector('.thruster-owner').addEventListener('change', (event) => { adminDraft[index].ownerId = event.target.value || null; renderThrusterConfig(); sendConfiguration(); });
    row.querySelector('.thruster-key').addEventListener('change', (event) => { adminDraft[index].key = event.target.value || null; sendConfiguration(); });
  });
}

function sendConfiguration() {
  sendSocket({
    type: 'raft:configure',
    count: adminDraft.length,
    thrusters: adminDraft,
    settings: { flowMode: $('flow-mode').value, timeLimit: Number($('time-limit').value) },
  });
}

function pressForKey(key, pressed) {
  if (roomState?.phase !== 'running') return;
  const matches = roomState.thrusters.map((thruster, index) => ({ thruster, index })).filter(({ thruster }) => thruster.ownerId === myPlayerId && thruster.key === key);
  if (!matches.length) return;
  for (const { index } of matches) {
    if (pressed && !pressedThrusters.has(index)) {
      pressedThrusters.add(index);
      sendSocket({ type: 'raft:input', index, pressed: true });
    } else if (!pressed && pressedThrusters.has(index)) {
      pressedThrusters.delete(index);
      sendSocket({ type: 'raft:input', index, pressed: false });
    }
  }
}

function releasePressed() {
  for (const index of pressedThrusters) sendSocket({ type: 'raft:input', index, pressed: false });
  pressedThrusters.clear();
}

$('create-room').addEventListener('click', createRoom);
$('join-room').addEventListener('click', joinRoom);
$('room-code-input').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
$('room-code-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') joinRoom(); });
$('thruster-count').addEventListener('change', (event) => {
  const count = Number(event.target.value);
  adminDraft = Array.from({ length: count }, (_, index) => adminDraft[index] || { id: String(index), name: `Thruster ${index + 1}`, ownerId: null, key: null });
  renderThrusterConfig();
  sendConfiguration();
});
$('flow-mode').addEventListener('change', sendConfiguration);
$('time-limit').addEventListener('change', sendConfiguration);
$('start-race').addEventListener('click', () => { $('room-error').textContent = ''; sendSocket({ type: 'raft:start' }); });
$('again-button').addEventListener('click', () => { $('room-error').textContent = ''; sendSocket({ type: 'raft:restart' }); });
$('reset-button').addEventListener('click', () => {
  if (roomState?.adminId === myPlayerId) sendSocket({ type: 'raft:stop' });
});
$('leave-room').addEventListener('click', () => { releasePressed(); sendSocket({ type: 'raft:leave' }); socket?.close(); returnToEntry(); });
$('copy-invite').addEventListener('click', async () => {
  const invite = `${location.origin}${location.pathname}?room=${roomState?.code || ''}`;
  try { await navigator.clipboard.writeText(invite); $('copy-invite').textContent = 'COPIED'; setTimeout(() => { $('copy-invite').textContent = 'COPY INVITE'; }, 1300); }
  catch { $('invite-link').textContent = invite; }
});
function openCoursePreview() {
  $('preview-overlay').classList.remove('hidden');
  requestAnimationFrame(() => drawCoursePreview($('course-preview-large'), true));
}
$('open-preview').addEventListener('click', openCoursePreview);
$('entry-preview').addEventListener('click', openCoursePreview);
$('close-preview').addEventListener('click', () => $('preview-overlay').classList.add('hidden'));
window.addEventListener('resize', () => {
  if (roomState?.phase === 'lobby') drawCoursePreview($('course-preview'));
  if (!$('preview-overlay').classList.contains('hidden')) drawCoursePreview($('course-preview-large'), true);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') $('preview-overlay').classList.add('hidden');
});
window.addEventListener('keydown', (event) => {
  if (ARROW_KEYS.includes(event.code)) {
    if (roomState?.phase === 'running') event.preventDefault();
    if (!event.repeat) pressForKey(event.code, true);
  }
});
window.addEventListener('keyup', (event) => { if (ARROW_KEYS.includes(event.code)) pressForKey(event.code, false); });
window.addEventListener('blur', releasePressed);
const invitedCode = new URLSearchParams(location.search).get('room');
if (invitedCode) $('room-code-input').value = invitedCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
if (new URLSearchParams(location.search).get('preview') === '1') requestAnimationFrame(openCoursePreview);

function smoothPolyline(points, steps = 5) {
  if (points.length < 3) return points;
  const output = [points[0]];
  for (let index = 0; index < points.length - 1; index++) {
    const p0 = points[Math.max(0, index - 1)];
    const p1 = points[index];
    const p2 = points[index + 1];
    const p3 = points[Math.min(points.length - 1, index + 2)];
    for (let step = 1; step <= steps; step++) {
      const t = step / steps, t2 = t * t, t3 = t2 * t;
      const x = .5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y = .5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      output.push({ x, y });
    }
  }
  return output;
}

function strokePath(graphics, points) {
  graphics.beginPath();
  graphics.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) graphics.lineTo(points[index].x, points[index].y);
  graphics.strokePath();
}

function drawArrow(graphics, x, y, angle, color, scale = 1) {
  const length = 13 * scale, half = 6 * scale;
  const tipX = x + Math.cos(angle) * length, tipY = y + Math.sin(angle) * length;
  const backX = x - Math.cos(angle) * length * .65, backY = y - Math.sin(angle) * length * .65;
  graphics.fillStyle(color, .55);
  graphics.fillTriangle(tipX, tipY, backX + Math.cos(angle + Math.PI / 2) * half, backY + Math.sin(angle + Math.PI / 2) * half, backX + Math.cos(angle - Math.PI / 2) * half, backY + Math.sin(angle - Math.PI / 2) * half);
}

function drawPlank(graphics, hazard) {
  const dx = Math.cos(hazard.angle) * hazard.length * .5;
  const dy = Math.sin(hazard.angle) * hazard.length * .5;
  graphics.lineStyle(hazard.thickness + 8, 0x09100f, .55).lineBetween(hazard.x + 5 - dx, hazard.y + 8 - dy, hazard.x + 5 + dx, hazard.y + 8 + dy);
  graphics.lineStyle(hazard.thickness + 3, 0x43291e, 1).lineBetween(hazard.x - dx, hazard.y - dy, hazard.x + dx, hazard.y + dy);
  graphics.lineStyle(hazard.thickness - 3, 0x9a6036, 1).lineBetween(hazard.x - dx, hazard.y - dy, hazard.x + dx, hazard.y + dy);
  const grainX = -Math.sin(hazard.angle) * 5, grainY = Math.cos(hazard.angle) * 5;
  for (const along of [-.34, 0, .31]) {
    const x = hazard.x + Math.cos(hazard.angle) * hazard.length * along;
    const y = hazard.y + Math.sin(hazard.angle) * hazard.length * along;
    graphics.lineStyle(2, 0x4c3327, .7).lineBetween(x - grainX, y - grainY, x + grainX, y + grainY);
  }
  for (const end of [-1, 1]) {
    const x = hazard.x + Math.cos(hazard.angle) * hazard.length * .43 * end;
    const y = hazard.y + Math.sin(hazard.angle) * hazard.length * .43 * end;
    graphics.fillStyle(0xd2a16c, .95).fillCircle(x, y, 3.2);
    graphics.fillStyle(0x493628, 1).fillCircle(x, y, 1.1);
  }
}

function drawBackwash(graphics, hazard) {
  graphics.fillStyle(0x071512, .55).fillCircle(hazard.x + 5, hazard.y + 7, hazard.radius + 12);
  graphics.fillStyle(0x173b3a, .96).fillCircle(hazard.x, hazard.y, hazard.radius + 5);
  graphics.lineStyle(4, 0x61d7d0, .92).strokeCircle(hazard.x, hazard.y, hazard.radius - 4);
  graphics.lineStyle(2, 0xc5fff0, .6).strokeCircle(hazard.x, hazard.y, hazard.radius - 14);
  graphics.lineStyle(2, 0x62cfc8, .7).lineBetween(hazard.x - 23, hazard.y + 18, hazard.x + 20, hazard.y - 17);
  graphics.lineStyle(2, 0x62cfc8, .7).lineBetween(hazard.x - 17, hazard.y - 20, hazard.x + 23, hazard.y + 16);
  drawArrow(graphics, hazard.x, hazard.y, -Math.PI / 2, 0xe1fff6, .7);
  graphics.fillStyle(0xe2fff6, .85).fillCircle(hazard.x, hazard.y, 4);
}

function drawCoursePreview(canvas, expanded = false) {
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  if (bounds.width < 2 || bounds.height < 2) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(bounds.width * dpr);
  canvas.height = Math.round(bounds.height * dpr);
  const context = canvas.getContext('2d');
  const width = bounds.width, height = bounds.height;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#0b1917';
  context.fillRect(0, 0, width, height);
  const pad = expanded ? 36 : 13;
  const scale = Math.min((width - pad * 2) / COURSE.width, (height - pad * 2) / COURSE.height);
  const offsetX = (width - COURSE.width * scale) / 2;
  const offsetY = (height - COURSE.height * scale) / 2;
  context.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  const strokeRiver = (color, lineWidth, alpha = 1) => {
    context.globalAlpha = alpha;
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.beginPath();
    COURSE.centerline.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y));
    context.stroke();
    context.globalAlpha = 1;
  };
  strokeRiver('#151e19', COURSE.riverWidth + 340);
  strokeRiver('#4a3327', COURSE.riverWidth + 150);
  strokeRiver('#5a7e68', COURSE.riverWidth + 42);
  strokeRiver('#287b79', COURSE.riverWidth);
  strokeRiver('#43a49a', COURSE.riverWidth - 42, .65);
  context.setLineDash([46, 54]);
  strokeRiver('#c9fff0', 3, .7);
  context.setLineDash([]);

  const distances = [0];
  for (let index = 1; index < COURSE.centerline.length; index++) {
    const a = COURSE.centerline[index - 1], b = COURSE.centerline[index];
    distances.push(distances[index - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const totalDistance = distances[distances.length - 1];
  const sample = (progress) => {
    const distance = Math.max(0, Math.min(totalDistance, progress * totalDistance));
    let index = 0;
    while (index < distances.length - 2 && distances[index + 1] < distance) index++;
    const a = COURSE.centerline[index], b = COURSE.centerline[index + 1];
    const length = Math.max(1, distances[index + 1] - distances[index]);
    const ratio = (distance - distances[index]) / length;
    const tangentX = (b.x - a.x) / length, tangentY = (b.y - a.y) / length;
    return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio, tangentX, tangentY };
  };
  for (const zone of COURSE.pitZones) {
    context.strokeStyle = '#ec5126';
    context.lineWidth = 45;
    context.beginPath();
    for (let progress = zone.start; progress <= zone.end + .001; progress += .012) {
      const point = sample(Math.min(progress, zone.end));
      const side = zone.side === 'right' ? 1 : -1;
      const x = point.x + point.tangentY * (COURSE.riverWidth / 2 + 36) * side;
      const y = point.y - point.tangentX * (COURSE.riverWidth / 2 + 36) * side;
      progress === zone.start ? context.moveTo(x, y) : context.lineTo(x, y);
    }
    context.stroke();
    context.strokeStyle = '#ffbf5a';
    context.lineWidth = 12;
    context.stroke();
  }
  for (const rapid of COURSE.rapids) {
    context.beginPath();
    context.fillStyle = '#c7fff0';
    context.globalAlpha = .2;
    context.arc(rapid.x, rapid.y, rapid.radius * .48, 0, Math.PI * 2);
    context.fill();
    context.globalAlpha = 1;
    context.strokeStyle = '#e2fff7';
    context.lineWidth = 5;
    context.beginPath();
    context.arc(rapid.x, rapid.y, rapid.radius * .36, .2, 2.2);
    context.stroke();
  }
  for (const hazard of COURSE.hazards) {
    if (hazard.kind === 'plank') {
      context.save();
      context.translate(hazard.x, hazard.y);
      context.rotate(hazard.angle);
      context.fillStyle = '#603c27';
      context.fillRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.strokeStyle = '#d39a62';
      context.lineWidth = 5;
      context.strokeRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.restore();
      continue;
    }
    const radius = hazard.radius || 36;
    context.beginPath();
    context.arc(hazard.x, hazard.y, radius, 0, Math.PI * 2);
    context.fillStyle = hazard.kind === 'rock' ? '#707b72' : hazard.kind === 'backwash' ? '#51d1ca' : '#d8ef65';
    context.fill();
    context.strokeStyle = hazard.kind === 'rock' ? '#e0e8dc' : '#effff2';
    context.lineWidth = 5;
    context.stroke();
    if (hazard.kind === 'backwash') {
      context.beginPath();
      context.arc(hazard.x, hazard.y, radius * .52, 0, Math.PI * 1.6);
      context.strokeStyle = '#0b3834';
      context.lineWidth = 9;
      context.stroke();
    }
  }
  for (const [point, label, color] of [[COURSE.start, 'PUT IN', '#80ebc5'], [COURSE.finish, 'TAKE OUT', '#d8ef65']]) {
    context.beginPath();
    context.arc(point.x, point.y, 42, 0, Math.PI * 2);
    context.fillStyle = color;
    context.fill();
    if (expanded) {
      context.fillStyle = '#f0f7ec';
      context.font = 'bold 66px DM Mono, monospace';
      context.fillText(label, point.x + 55, point.y + 16);
    }
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (expanded) {
    context.fillStyle = '#a9beb0';
    context.font = '11px DM Mono, monospace';
    context.fillText('LONG RUN · 7 RAPIDS · 26 HAZARDS', 16, height - 14);
  }
}

class RiverScene extends Phaser.Scene {
  constructor() { super('RiverScene'); }

  init(data) {
    this.crewSize = Math.max(3, Math.min(6, Number(data.crewSize) || 3));
    this.lastState = latestGameState;
    sceneRef = this;
  }

  create() {
    this.cameras.main.setBounds(0, 0, COURSE.width, COURSE.height);
    this.cameras.main.setBackgroundColor('#1b0b10');
    this.drawCourse();
    this.flowFx = this.add.graphics().setDepth(2.5);
    this.hellFx = this.add.graphics().setDepth(2.7);
    this.raft = this.add.graphics().setDepth(20);
    this.createThrusterTags();
    this.cameraTarget = this.add.zone(COURSE.start.x, COURSE.start.y, 2, 2);
    this.cameraTarget.setDepth(0);
    this.cameras.main.startFollow(this.cameraTarget, true, .075, .075);
    this.cameras.main.setZoom(.9);
    this.scale.on('resize', this.onResize, this);
    this.onResize({ width: this.scale.width, height: this.scale.height });

    this.events.once('shutdown', () => {
      sceneRef = null;
    });
    if (this.lastState) this.setState(this.lastState);
  }

  onResize(size) {
    if (!this.cameras?.main) return;
    const zoom = Phaser.Math.Clamp(Math.min(size.width / 880, size.height / 590), .56, .9);
    this.cameras.main.setZoom(zoom);
  }

  drawCourse() {
    const ground = this.add.graphics().setDepth(0);
    ground.fillStyle(0x1b0b10, 1).fillRect(0, 0, COURSE.width, COURSE.height);
    ground.fillStyle(0x522019, .17).fillRect(0, 0, COURSE.width, COURSE.height);
    for (let y = 90; y < COURSE.height; y += 105) {
      for (let x = 80 + ((Math.floor(y / 105) % 2) * 38); x < COURSE.width; x += 145) {
        ground.fillStyle(0xff7641, .12).fillCircle(x, y, 1.5);
      }
    }

    const line = smoothPolyline(COURSE.centerline, 5);
    const banks = this.add.graphics().setDepth(1);
    // A layered lava trench surrounds the river; the bright lip marks the
    // lethal bank before the darker stone and shallow shelf.
    banks.lineStyle(COURSE.riverWidth + 220, 0x32131a, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 190, 0x48201d, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 160, 0x70503a, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 128, 0x3b392c, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 70, 0x263b31, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 46, 0x748052, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth + 25, 0x9a996a, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth, 0x347f79, 1); strokePath(banks, line);
    banks.lineStyle(COURSE.riverWidth - 34, 0x2e7975, 1); strokePath(banks, line);
    banks.lineStyle(2, 0x8de0c6, .17); strokePath(banks, line);

    this.flowSamples = [{ ...line[0], distance: 0 }];
    for (let index = 1; index < line.length; index++) {
      const previous = line[index - 1], point = line[index];
      this.flowSamples.push({ ...point, distance: this.flowSamples[index - 1].distance + Math.hypot(point.x - previous.x, point.y - previous.y) });
    }
    this.flowLength = this.flowSamples[this.flowSamples.length - 1].distance;

    // Broken shale and pale spray mark the banks at raft scale all the way
    // through the longer downstream section.
    const shore = this.add.graphics().setDepth(2.1);
    for (let index = 6; index < this.flowSamples.length - 6; index += 8) {
      const point = this.flowSamples[index];
      const before = this.flowSamples[index - 3], after = this.flowSamples[index + 3];
      const angle = Math.atan2(after.y - before.y, after.x - before.x);
      const nx = -Math.sin(angle), ny = Math.cos(angle);
      for (const side of [-1, 1]) {
        const offset = COURSE.riverWidth * .5 + 31 + (index % 3) * 10;
        const x = point.x + nx * offset * side, y = point.y + ny * offset * side;
        const radius = 5 + (index % 4) * 1.4;
        shore.fillStyle(0x101b17, .65).fillCircle(x + 2, y + 3, radius + 3);
        shore.fillStyle(index % 2 ? 0x555349 : 0x687061, .94).fillCircle(x, y, radius);
        shore.fillStyle(0xb1a98d, .65).fillCircle(x - 2, y - 2, radius * .34);
      }
    }

    const pits = this.add.graphics().setDepth(1.6);
    for (const zone of COURSE.pitZones) {
      const points = [];
      const start = zone.start * this.flowLength, end = zone.end * this.flowLength;
      for (let distance = start; distance <= end + 1; distance += 15) {
        const point = this.pointAlongFlow(Math.min(distance, end));
        const side = zone.side === 'right' ? 1 : -1;
        const offset = COURSE.riverWidth * .5 + 45;
        points.push({ x: point.x + Math.sin(point.angle) * offset * side, y: point.y - Math.cos(point.angle) * offset * side });
      }
      if (points.length > 1) {
        pits.lineStyle(78, 0x651b1b, .92); strokePath(pits, points);
        pits.lineStyle(48, 0xe4471d, .95); strokePath(pits, points);
        pits.lineStyle(19, 0xffa13d, 1); strokePath(pits, points);
        pits.lineStyle(4, 0xffe28a, .9); strokePath(pits, points);
      }
    }

    const scenery = this.add.graphics().setDepth(3);
    for (const hazard of COURSE.hazards) {
      if (hazard.kind === 'backwash') {
        drawBackwash(scenery, hazard);
      } else if (hazard.kind === 'plank') {
        drawPlank(scenery, hazard);
      } else if (hazard.kind === 'bumper') {
        scenery.fillStyle(0x081511, .42).fillCircle(hazard.x + 4, hazard.y + 6, hazard.radius + 8);
        scenery.fillStyle(0xd8ef65, .18).fillCircle(hazard.x, hazard.y, hazard.radius + 9);
        scenery.fillStyle(0xb8d84f, 1).fillCircle(hazard.x, hazard.y, hazard.radius);
        scenery.lineStyle(4, 0xf2ff9c, .9).strokeCircle(hazard.x, hazard.y, hazard.radius - 4);
        scenery.fillStyle(0x4f6932, .8).fillCircle(hazard.x, hazard.y, hazard.radius * .37);
      } else {
        scenery.fillStyle(0x07100f, .5).fillCircle(hazard.x + 7, hazard.y + 8, hazard.radius + 11);
        scenery.fillStyle(0x3d4d4b, 1).fillCircle(hazard.x, hazard.y, hazard.radius + 3);
        scenery.fillStyle(0x64716c, 1).fillTriangle(hazard.x - 23, hazard.y + 8, hazard.x - 7, hazard.y - hazard.radius - 4, hazard.x + 1, hazard.y + 13);
        scenery.fillStyle(0x52605a, 1).fillTriangle(hazard.x - 1, hazard.y + 13, hazard.x + 9, hazard.y - hazard.radius - 3, hazard.x + 25, hazard.y + 7);
        scenery.lineStyle(2, 0x86938b, .7).strokeCircle(hazard.x, hazard.y, hazard.radius + 3);
      }
    }

    this.drawGate(COURSE.start, true);
    const previous = COURSE.centerline[Math.max(0, COURSE.centerline.length - 2)];
    const finishAngle = Math.atan2(COURSE.finish.y - previous.y, COURSE.finish.x - previous.x) + Math.PI / 2;
    this.drawGate({ ...COURSE.finish, angle: finishAngle }, false);
    const labelStyle = { fontFamily: 'DM Mono, monospace', fontSize: '14px', color: '#ddf3dd', stroke: '#10221e', strokeThickness: 4, align: 'center' };
    this.add.text(COURSE.start.x - 88, COURSE.start.y + 72, 'PUT IN', { ...labelStyle, color: '#a6e8cb', fontSize: '12px' }).setDepth(4);
    this.add.text(COURSE.finish.x - 86, COURSE.finish.y + 90, 'TAKE OUT', { ...labelStyle, color: '#d8ef65', fontSize: '12px' }).setDepth(4);
    this.add.text(980, 925, 'THE OXBOW', { ...labelStyle, color: '#a4c7c0', fontSize: '11px' }).setDepth(4);
    this.add.text(380, 1770, 'BACKWASH', { ...labelStyle, color: '#a4c7c0', fontSize: '11px' }).setDepth(4);
    COURSE.rapids.forEach((rapid, index) => {
      this.add.circle(rapid.x, rapid.y, rapid.radius * .56, 0xcdf8ee, .07).setStrokeStyle(2, 0xd9fff5, .3).setDepth(2);
      this.add.text(rapid.x - 42, rapid.y - 12, `RAPIDS ${index + 1}`, { ...labelStyle, color: '#d5fff1', fontSize: '10px' }).setDepth(4);
    });
  }

  pointAlongFlow(distance) {
    const samples = this.flowSamples;
    let low = 0, high = samples.length - 1;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if (samples[mid].distance < distance) low = mid;
      else high = mid;
    }
    const a = samples[low], b = samples[high];
    const ratio = (distance - a.distance) / Math.max(1, b.distance - a.distance);
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    return { x: a.x + dx * ratio, y: a.y + dy * ratio, angle: Math.atan2(dy, dx) };
  }

  updateRiverFx(time) {
    const flow = this.flowFx;
    flow.clear();
    const travel = time * .105;
    for (let index = 0; index < 90; index++) {
      const distance = ((index * 66 + travel) % this.flowLength + this.flowLength) % this.flowLength;
      const point = this.pointAlongFlow(distance);
      const lane = (index % 5) - 2;
      const offset = lane * 25 + Math.sin(time * .0018 + index * 1.7) * 5;
      const nx = -Math.sin(point.angle), ny = Math.cos(point.angle);
      const x = point.x + nx * offset, y = point.y + ny * offset;
      const length = index % 4 === 0 ? 33 : 18;
      const tailX = x - Math.cos(point.angle) * length, tailY = y - Math.sin(point.angle) * length;
      flow.lineStyle(index % 4 === 0 ? 3 : 1.7, index % 4 === 0 ? 0xe4fff7 : 0x8fe6d9, index % 4 === 0 ? .72 : .5);
      flow.lineBetween(tailX, tailY, x, y);
      if (index % 4 === 0) drawArrow(flow, x, y, point.angle, 0xd9fff3, .45);
    }
    for (const rapid of COURSE.rapids) {
      for (let index = 0; index < 15; index++) {
        const angle = index * 2.399 + time * .00045;
        const radius = 20 + ((index * 19 + time * .055) % Math.max(25, rapid.radius * .42));
        const x = rapid.x + Math.cos(angle) * radius;
        const y = rapid.y + Math.sin(angle) * radius * .42;
        flow.lineStyle(2 + (index % 2), 0xeafff9, .36 + .2 * Math.sin(time * .004 + index));
        flow.lineBetween(x - 9, y - 3, x + 10, y + 3);
      }
    }

    const hell = this.hellFx;
    hell.clear();
    for (let index = 3; index < this.flowSamples.length - 3; index += 15) {
      const point = this.flowSamples[index];
      const progress = point.distance / this.flowLength;
      const zones = COURSE.pitZones.filter((zone) => progress >= zone.start && progress <= zone.end);
      if (!zones.length) continue;
      const before = this.flowSamples[index - 2], after = this.flowSamples[index + 2];
      const angle = Math.atan2(after.y - before.y, after.x - before.x);
      const nx = -Math.sin(angle), ny = Math.cos(angle);
      for (const zone of zones) {
        const side = zone.side === 'right' ? -1 : 1;
        const flicker = .65 + .35 * Math.sin(time * .009 + index * 1.4 + side);
        const base = COURSE.riverWidth * .5 + 4;
        const reach = 25 + 19 * flicker;
        const bx = point.x + nx * base * side, by = point.y + ny * base * side;
        const tx = point.x + nx * (base + reach) * side, ty = point.y + ny * (base + reach) * side;
        hell.fillStyle(0xff491d, .3 + .4 * flicker).fillTriangle(bx - ny * 8, by + nx * 8, bx + ny * 8, by - nx * 8, tx, ty);
        hell.fillStyle(0xffd05a, .45 + .4 * flicker).fillTriangle(bx - ny * 3, by + nx * 3, bx + ny * 3, by - nx * 3, tx, ty);
      }
    }
  }

  drawGate(point, start) {
    const angle = point.angle ?? Math.PI / 2;
    const nx = Math.cos(angle + Math.PI / 2), ny = Math.sin(angle + Math.PI / 2);
    const half = COURSE.riverWidth * .46;
    const x1 = point.x - nx * half, y1 = point.y - ny * half;
    const x2 = point.x + nx * half, y2 = point.y + ny * half;
    const gate = this.add.graphics().setDepth(5);
    gate.lineStyle(12, start ? 0x80ebc5 : 0xd8ef65, .2).lineBetween(x1, y1, x2, y2);
    gate.lineStyle(5, start ? 0x80ebc5 : 0xd8ef65, .95).lineBetween(x1, y1, x2, y2);
    const count = 9;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1), x = x1 + (x2 - x1) * t, y = y1 + (y2 - y1) * t;
      gate.fillStyle(i % 2 ? 0x14231f : (start ? 0xd8ef65 : 0x80ebc5), 1).fillCircle(x, y, 5);
    }
  }

  setState(state) {
    if (!state || !this.raft) { this.lastState = state; return; }
    this.lastState = state;
    this.updateRiverFx(this.time.now);
    this.cameraTarget.setPosition(state.boat.x, state.boat.y);
    this.renderRaft(state);
    this.positionThrusterTags(state);
    this.updateHud(state);
  }

  createThrusterTags() {
    this.thrusterTags = (roomState?.thrusters || []).map((thruster, index) => {
      const color = COLORS[index % COLORS.length];
      const text = this.add.text(0, 0, thruster.name, {
        fontFamily: 'DM Mono, monospace', fontSize: '9px', color: '#edf8ef',
      }).setOrigin(0, .5);
      const width = Math.min(150, text.width + 24);
      const plate = this.add.graphics();
      plate.fillStyle(0x07120f, .94).fillRoundedRect(-width / 2, -10, width, 20, 6);
      plate.lineStyle(1.5, color, .92).strokeRoundedRect(-width / 2, -10, width, 20, 6);
      const dot = this.add.circle(-width / 2 + 8, 0, 3.5, color, 1);
      text.setPosition(-width / 2 + 15, 0);
      const container = this.add.container(0, 0, [plate, dot, text]).setDepth(24);
      return { container, color };
    });
  }

  positionThrusterTags(state) {
    if (!this.thrusterTags) return;
    state.avatars.forEach((avatar, index) => {
      const tag = this.thrusterTags[index];
      if (!tag) return;
      const angle = Math.atan2(avatar.y - state.boat.y, avatar.x - state.boat.x);
      tag.container.setPosition(state.boat.x + Math.cos(angle) * 71, state.boat.y + Math.sin(angle) * 71);
      tag.container.setAlpha(avatar.alive ? 1 : .55);
    });
  }

  update() {
    if (!this.lastState) return;
    this.updateRiverFx(this.time.now);
    this.cameraTarget.setPosition(this.lastState.boat.x, this.lastState.boat.y);
  }

  renderRaft(state) {
    const g = this.raft;
    g.clear();
    const { x, y, angle } = state.boat;
    const radius = 33;
    g.fillStyle(0x03100e, .42).fillEllipse(x + 4, y + 7, radius * 2.25, radius * 1.62);
    g.fillStyle(0x95613c, 1).fillCircle(x, y, radius + 5);
    g.lineStyle(4, 0x503923, 1).strokeCircle(x, y, radius + 2);
    g.fillStyle(0xc89355, 1).fillCircle(x, y, radius - 2);
    g.lineStyle(3, 0xf2d08d, .8).strokeCircle(x, y, radius - 6);
    // Plank seams keep a round raft readable while the center stripe shows hull orientation.
    for (let index = 0; index < 8; index++) {
      const seam = angle + index * Math.PI / 4;
      const sx = x + Math.cos(seam) * 8, sy = y + Math.sin(seam) * 8;
      const ex = x + Math.cos(seam) * (radius - 7), ey = y + Math.sin(seam) * (radius - 7);
      g.lineStyle(2, 0x593c29, .65).lineBetween(sx, sy, ex, ey);
    }
    const noseX = x + Math.cos(angle) * (radius + 10), noseY = y + Math.sin(angle) * (radius + 10);
    drawArrow(g, x, y, angle, 0xfff0bd, .74);
    g.fillStyle(0x14302a, 1).fillCircle(noseX, noseY, 4);

    state.avatars.forEach((avatar, index) => {
      const color = COLORS[index % COLORS.length];
      const seatX = avatar.x, seatY = avatar.y;
      const awayAngle = Math.atan2(seatY - y, seatX - x);
      if (avatar.thrusting && avatar.alive) {
        const pulse = 10 + (Math.sin(this.time.now * .035 + index) + 1) * 5;
        const tipX = seatX + Math.cos(awayAngle) * (16 + pulse), tipY = seatY + Math.sin(awayAngle) * (16 + pulse);
        const midX = seatX + Math.cos(awayAngle) * 13, midY = seatY + Math.sin(awayAngle) * 13;
        const sideX = Math.cos(awayAngle + Math.PI / 2) * 6, sideY = Math.sin(awayAngle + Math.PI / 2) * 6;
        g.fillStyle(0x99ffe0, .96).fillTriangle(tipX, tipY, midX + sideX, midY + sideY, midX - sideX, midY - sideY);
        g.fillStyle(0xf5f7bd, .7).fillCircle(seatX + Math.cos(awayAngle) * 8, seatY + Math.sin(awayAngle) * 8, 5);
      }
      g.lineStyle(2, 0x14251f, 1).strokeCircle(seatX, seatY, 11);
      g.fillStyle(avatar.alive ? color : 0x5d6860, 1).fillCircle(seatX, seatY, 9);
      const eyeX = seatX - Math.cos(awayAngle) * 4, eyeY = seatY - Math.sin(awayAngle) * 4;
      g.fillStyle(0x17302a, 1).fillCircle(eyeX, eyeY, 2.3);
      g.fillStyle(0xeaf3e9, 1).fillCircle(seatX, seatY, 2);
      g.lineStyle(2, color, avatar.thrusting ? 1 : .32).strokeCircle(seatX, seatY, 13);
    });
  }

  updateHud(state) {
    const speed = Math.hypot(state.boat.vx, state.boat.vy) / 100;
    $('speed-value').textContent = speed.toFixed(1);
    $('progress-value').textContent = `${Math.round(state.progress || 0)}%`;
    const degrees = (Math.atan2(state.boat.vy, state.boat.vx) * 180 / Math.PI + 360) % 360;
    const directions = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
    const directionIndex = Math.round(degrees / 45) % 8;
    $('direction-label').textContent = `DRIFT ${directions[directionIndex]} · FLOW ${Math.round((state.flow?.strength || 0) * 10) / 10}`;
    updateCrewList(state.avatars, roomState?.thrusters || [], roomState?.players || []);
    const totalSeconds = Math.ceil(state.timeLeft ?? Math.max(0, (state.timeLimit || 180) - state.elapsed));
    $('timer-value').textContent = `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
    if (state.status === 'wrecked') $('run-label').textContent = 'HAZARD HIT · CREW OUT';
    else if (state.status === 'finished') $('run-label').textContent = 'FINISH CROSSED';
    else if (state.status === 'timedout') $('run-label').textContent = 'TIME EXPIRED · CREW OUT';
    else if (state.flow?.rapid > .12) $('run-label').textContent = 'WHITEWATER · HOLD YOUR LINE';
    else if (roomState?.settings?.flowMode === 'rapids-only') $('run-label').textContent = 'RAPIDS ONLY · THRUST TO MOVE';
    else $('run-label').textContent = 'CURRENT RUNNING · CREW ON BOARD';
  }
}

function updateCrewList(avatars, thrusters, players) {
  $('crew-list').innerHTML = thrusters.map((thruster, index) => {
    const avatar = avatars?.[index];
    const light = !avatar?.alive && avatar ? '' : avatar?.thrusting ? 'hot' : 'mint';
    const state = avatar ? (!avatar.alive ? 'KNOCKED OUT' : avatar.thrusting ? 'THRUSTING' : 'DRIFTING') : 'ON BOARD';
    const owner = players.find((player) => player.id === thruster.ownerId)?.name || 'UNASSIGNED';
    return `<div class="crew-row"><i class="crew-light ${light}"></i><i class="thruster-swatch" style="background:${colorHex(index)};color:${colorHex(index)}"></i><span>${safeText(thruster.name)} · ${safeText(owner)} · ${state}</span></div>`;
  }).join('');
  $('key-list').innerHTML = thrusters.map((thruster, index) => {
    const owner = players.find((player) => player.id === thruster.ownerId)?.name || 'UNASSIGNED';
    const active = avatars?.[index]?.thrusting ? 'active' : '';
    return `<div class="key-row ${active}"><span class="key-cap" style="border-color:${colorHex(index)}">${KEY_LABELS[thruster.key] || '—'}</span><span>${safeText(thruster.name)} · ${safeText(owner)}</span><i class="key-state"></i></div>`;
  }).join('');
}

game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-container',
  backgroundColor: '#0b1817',
  antialias: true,
  scale: { mode: Phaser.Scale.RESIZE, autoCenter: Phaser.Scale.CENTER_BOTH },
  render: { roundPixels: true, powerPreference: 'high-performance' },
  scene: [RiverScene],
});

showEntry();
