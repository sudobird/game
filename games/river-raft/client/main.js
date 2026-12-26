import Phaser from 'phaser';
import { COURSE } from '../shared/course.js';
import './style.css';

const COLORS = [0x80ebc5, 0xd8ef65, 0x83c9ff, 0xffa36c, 0xd5a0ff, 0xff7f9f];
const ARROW_KEYS = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'];
const KEY_LABELS = { ArrowLeft: '← LEFT', ArrowUp: '↑ UP', ArrowRight: '→ RIGHT', ArrowDown: '↓ DOWN' };
const $ = (id) => document.getElementById(id);
const colorHex = (index) => `#${COLORS[index % COLORS.length].toString(16).padStart(6, '0')}`;
const defaultCrew = (boatType, count) => Array.from({ length: count }, (_, index) => {
  const longboat = boatType === 'longboat';
  return {
    id: String(index),
    name: `${longboat ? 'Rower' : 'Thruster'} ${index + 1}`,
    ownerId: null,
    key: longboat ? 'ArrowUp' : ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'][index % 4],
    keyBack: longboat ? 'ArrowDown' : null,
  };
});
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
let finishOverlayTimer = null;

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
    $('finish-title').innerHTML = latestGameState.status === 'finished' ? 'Run<br /><em>complete.</em>' : latestGameState.status === 'timedout' ? 'Time<br /><em>is up.</em>' : 'Boat<br /><em>wrecked.</em>';
    $('finish-copy').textContent = latestGameState.status === 'finished'
      ? `Finished in ${formatClock(latestGameState.elapsed)} with ${formatClock(latestGameState.timeLeft)} left on the ${formatClock(latestGameState.timeLimit)} clock.`
      : latestGameState.status === 'timedout'
        ? `The clock ran out after ${formatClock(latestGameState.elapsed)}. Reset the crew and try a quicker route.`
        : `The run ended after ${formatClock(latestGameState.elapsed)}. Hull life ran out after collisions, or the boat dropped into a marked lava pit.`;
    $('again-button').classList.toggle('hidden', roomState.adminId !== myPlayerId);
    if (latestGameState.status === 'wrecked' && $('finish-overlay').classList.contains('hidden')) {
      if (!finishOverlayTimer) finishOverlayTimer = setTimeout(() => {
        finishOverlayTimer = null;
        if (roomState?.phase === 'finished') $('finish-overlay').classList.remove('hidden');
      }, 1550);
    } else {
      if (finishOverlayTimer) clearTimeout(finishOverlayTimer);
      finishOverlayTimer = null;
      $('finish-overlay').classList.remove('hidden');
    }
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
    $('boat-type').value = roomState.settings?.boatType || 'raft';
    $('thruster-count').querySelector('option[value="2"]').disabled = false;
    $('crew-count-label').textContent = roomState.settings?.boatType === 'longboat' ? 'ROWERS' : 'THRUSTERS';
    $('flow-mode').value = roomState.settings?.flowMode || 'full';
    $('time-limit').value = String(roomState.settings?.timeLimit || 180);
    $('hull-life-enabled').checked = roomState.settings?.hullLifeEnabled !== false;
    $('hull-life-enabled').nextElementSibling.textContent = $('hull-life-enabled').checked ? 'ENABLED' : 'DISABLED';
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
  const longboat = $('boat-type').value === 'longboat';
  const configHead = $('thruster-config').previousElementSibling;
  configHead?.classList.toggle('longboat-config', longboat);
  if (configHead) {
    const labels = configHead.querySelectorAll('span');
    if (labels[2]) labels[2].textContent = longboat ? 'FORWARD' : 'KEY';
    if (longboat && labels.length < 4) configHead.insertAdjacentHTML('beforeend', '<span>REVERSE</span>');
    if (!longboat && labels.length > 3) labels[3].remove();
  }
  $('thruster-config').innerHTML = adminDraft.map((thruster, index) => `<div class="config-row ${longboat ? 'longboat-config' : ''}" data-index="${index}"><label class="name-field"><i class="thruster-swatch" style="background:${colorHex(index)};color:${colorHex(index)}"></i><input class="thruster-name" maxlength="24" value="${safeText(thruster.name)}" aria-label="${longboat ? 'Rower' : 'Thruster'} ${index + 1} name" /></label><select class="thruster-owner" aria-label="${longboat ? 'Rower' : 'Thruster'} ${index + 1} player"><option value="">UNASSIGNED</option>${roomState.players.map((player) => `<option value="${player.id}" ${thruster.ownerId === player.id ? 'selected' : ''}>${safeText(player.name)}</option>`).join('')}</select><select class="thruster-key" aria-label="${longboat ? 'Forward' : ''} arrow key">${keyOptions(thruster.key)}</select>${longboat ? `<select class="thruster-key-back" aria-label="Reverse arrow key">${keyOptions(thruster.keyBack)}</select>` : ''}</div>`).join('');
  $('thruster-config').querySelectorAll('.config-row').forEach((row) => {
    const index = Number(row.dataset.index);
    row.querySelector('.thruster-name').addEventListener('change', (event) => { adminDraft[index].name = event.target.value.trim() || `Thruster ${index + 1}`; sendConfiguration(); });
    row.querySelector('.thruster-owner').addEventListener('change', (event) => { adminDraft[index].ownerId = event.target.value || null; renderThrusterConfig(); sendConfiguration(); });
    row.querySelector('.thruster-key').addEventListener('change', (event) => { adminDraft[index].key = event.target.value || null; sendConfiguration(); });
    row.querySelector('.thruster-key-back')?.addEventListener('change', (event) => { adminDraft[index].keyBack = event.target.value || null; sendConfiguration(); });
  });
}

function sendConfiguration() {
  sendSocket({
    type: 'raft:configure',
    count: adminDraft.length,
    thrusters: adminDraft,
    settings: {
      flowMode: $('flow-mode').value,
      timeLimit: Number($('time-limit').value),
      boatType: $('boat-type').value,
      hullLifeEnabled: $('hull-life-enabled').checked,
    },
  });
}

function pressForKey(key, pressed) {
  if (roomState?.phase !== 'running') return;
  const longboat = roomState.settings?.boatType === 'longboat';
  const matches = roomState.thrusters.map((thruster, index) => ({ thruster, index }))
    .flatMap(({ thruster, index }) => [
      ...(thruster.ownerId === myPlayerId && thruster.key === key ? [{ index, direction: 'forward' }] : []),
      ...(longboat && thruster.ownerId === myPlayerId && thruster.keyBack === key ? [{ index, direction: 'back' }] : []),
    ]);
  if (!matches.length) return;
  for (const { index, direction } of matches) {
    const token = `${index}:${direction}`;
    if (pressed && !pressedThrusters.has(token)) {
      pressedThrusters.add(token);
      sendSocket({ type: 'raft:input', index, direction, key, pressed: true });
    } else if (!pressed && pressedThrusters.has(token)) {
      pressedThrusters.delete(token);
      sendSocket({ type: 'raft:input', index, direction, key, pressed: false });
    }
  }
}

function releasePressed() {
  for (const token of pressedThrusters) {
    const [indexText, direction] = token.split(':');
    const index = Number(indexText), thruster = roomState?.thrusters[index];
    const key = direction === 'back' ? thruster?.keyBack : thruster?.key;
    sendSocket({ type: 'raft:input', index, direction, key, pressed: false });
  }
  pressedThrusters.clear();
}

$('create-room').addEventListener('click', createRoom);
$('join-room').addEventListener('click', joinRoom);
$('room-code-input').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
$('room-code-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') joinRoom(); });
$('thruster-count').addEventListener('change', (event) => {
  const longboat = $('boat-type').value === 'longboat';
  const count = Math.max(2, Number(event.target.value));
  event.target.value = String(count);
  adminDraft = Array.from({ length: count }, (_, index) => adminDraft[index] || defaultCrew(longboat ? 'longboat' : 'raft', index + 1)[index]);
  $('crew-count-label').textContent = longboat ? 'ROWERS' : 'THRUSTERS';
  renderThrusterConfig();
  sendConfiguration();
});
$('flow-mode').addEventListener('change', sendConfiguration);
$('time-limit').addEventListener('change', sendConfiguration);
$('hull-life-enabled').addEventListener('change', () => {
  $('hull-life-enabled').nextElementSibling.textContent = $('hull-life-enabled').checked ? 'ENABLED' : 'DISABLED';
  sendConfiguration();
});
$('boat-type').addEventListener('change', () => {
  const longboat = $('boat-type').value === 'longboat';
  adminDraft = defaultCrew(longboat ? 'longboat' : 'raft', longboat ? 6 : 4);
  $('thruster-count').querySelector('option[value="2"]').disabled = false;
  $('thruster-count').value = String(adminDraft.length);
  $('crew-count-label').textContent = longboat ? 'ROWERS' : 'THRUSTERS';
  renderThrusterConfig();
  sendConfiguration();
});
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
$('global-preview').addEventListener('click', openCoursePreview);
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
  for (const zone of COURSE.pitZones) {
    const point = sample((zone.start + zone.end) / 2);
    const side = zone.side === 'right' ? 1 : -1;
    const offset = COURSE.riverWidth / 2 + 45;
    const x = point.x + point.tangentY * offset * side;
    const y = point.y - point.tangentX * offset * side;
    context.beginPath(); context.arc(x, y, 205, 0, Math.PI * 2); context.fillStyle = 'rgba(255,70,25,.2)'; context.fill();
    context.beginPath(); context.arc(x, y, 112, 0, Math.PI * 2); context.strokeStyle = '#ff6c2f'; context.lineWidth = 14; context.stroke();
    context.beginPath(); context.arc(x, y, 12, 0, Math.PI * 2); context.fillStyle = '#08090d'; context.fill();
    context.beginPath(); context.arc(x, y, 15, 0, Math.PI * 2); context.strokeStyle = '#ffd36a'; context.lineWidth = 6; context.stroke();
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
    if (hazard.kind === 'plank' || hazard.kind === 'moving-plank') {
      context.save();
      context.translate(hazard.x, hazard.y);
      context.rotate(hazard.angle);
      context.fillStyle = hazard.kind === 'moving-plank' ? '#cb7940' : '#603c27';
      context.fillRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.strokeStyle = '#d39a62';
      context.lineWidth = 5;
      context.strokeRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.restore();
      continue;
    }
    if (hazard.kind === 'crate') {
      context.save(); context.translate(hazard.x, hazard.y); context.rotate(hazard.angle);
      context.fillStyle = '#9b7048'; context.strokeStyle = '#ead19b'; context.lineWidth = 5;
      context.fillRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.strokeRect(-hazard.length / 2, -hazard.thickness / 2, hazard.length, hazard.thickness);
      context.restore(); continue;
    }
    if (hazard.kind === 'spike') {
      context.beginPath(); context.moveTo(hazard.x, hazard.y - hazard.radius); context.lineTo(hazard.x + hazard.radius, hazard.y + hazard.radius * .7); context.lineTo(hazard.x - hazard.radius, hazard.y + hazard.radius * .7); context.closePath();
      context.fillStyle = '#aeb7a9'; context.fill(); context.strokeStyle = '#f1f5df'; context.lineWidth = 5; context.stroke(); continue;
    }
    if (hazard.kind === 'rock') {
      const r = 72;
      context.beginPath(); context.arc(hazard.x, hazard.y, r, 0, Math.PI * 2); context.fillStyle = '#123a3b'; context.fill();
      context.beginPath(); context.arc(hazard.x, hazard.y, r * .78, 0, Math.PI * 2); context.strokeStyle = '#64d5ca'; context.lineWidth = 8; context.stroke();
      for (let arm = 0; arm < 3; arm++) {
        context.beginPath(); context.arc(hazard.x, hazard.y, r * (.55 + arm * .12), arm * 2.1, arm * 2.1 + 3.5); context.strokeStyle = '#b5f6e8'; context.lineWidth = 5; context.stroke();
      }
      context.beginPath(); context.arc(hazard.x, hazard.y, 15, 0, Math.PI * 2); context.fillStyle = '#02070a'; context.fill();
      context.beginPath(); context.arc(hazard.x, hazard.y, 19, 0, Math.PI * 2); context.strokeStyle = '#ffba50'; context.lineWidth = 5; context.stroke();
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
    context.fillText('LONG RUN · 7 RAPIDS · 29 HAZARDS', 16, height - 14);
  }
}

class RiverScene extends Phaser.Scene {
  constructor() { super('RiverScene'); }

  init(data) {
    this.crewSize = Math.max(2, Math.min(6, Number(data.crewSize) || 2));
    this.lastState = latestGameState;
    sceneRef = this;
  }

  create() {
    this.cameras.main.setBounds(0, 0, COURSE.width, COURSE.height);
    this.cameras.main.setBackgroundColor('#1b0b10');
    this.drawCourse();
    this.flowFx = this.add.graphics().setDepth(2.5);
    this.hellFx = this.add.graphics().setDepth(2.7);
    this.whirlpoolFx = this.add.graphics().setDepth(3.2);
    this.raft = this.add.graphics().setDepth(20);
    this.impactFx = this.add.graphics().setDepth(26);
    this.movingPlankFx = this.add.graphics().setDepth(10);
    this.impactSeen = 0;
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
        pits.lineStyle(106, 0x180e13, 1); strokePath(pits, points);
        pits.lineStyle(88, 0x50131a, 1); strokePath(pits, points);
        pits.lineStyle(63, 0xc42b17, 1); strokePath(pits, points);
        pits.lineStyle(38, 0xff5a1e, 1); strokePath(pits, points);
        pits.lineStyle(16, 0xffbf45, 1); strokePath(pits, points);
        for (const point of points.filter((_, index) => index % 4 === 0)) {
          pits.fillStyle(0xffe778, .9).fillCircle(point.x, point.y, 5);
          pits.fillStyle(0xff5522, .8).fillCircle(point.x + 12, point.y - 9, 3);
        }
        const center = points[Math.floor(points.length / 2)];
        this.add.text(center.x - 36, center.y - 13, 'SINK CORE', { fontFamily: 'DM Mono, monospace', fontSize: '10px', color: '#fff0c3', stroke: '#55120e', strokeThickness: 5 }).setDepth(4);
      }
    }

    const scenery = this.add.graphics().setDepth(3);
    for (const hazard of COURSE.hazards) {
      if (hazard.kind === 'moving-plank') {
        // Rendered from authoritative physics snapshots as it swings.
      } else if (hazard.kind === 'backwash') {
        drawBackwash(scenery, hazard);
      } else if (hazard.kind === 'plank') {
        drawPlank(scenery, hazard);
      } else if (hazard.kind === 'bumper') {
        scenery.fillStyle(0x081511, .42).fillCircle(hazard.x + 4, hazard.y + 6, hazard.radius + 8);
        scenery.fillStyle(0xd8ef65, .18).fillCircle(hazard.x, hazard.y, hazard.radius + 9);
        scenery.fillStyle(0xb8d84f, 1).fillCircle(hazard.x, hazard.y, hazard.radius);
        scenery.lineStyle(4, 0xf2ff9c, .9).strokeCircle(hazard.x, hazard.y, hazard.radius - 4);
        scenery.fillStyle(0x4f6932, .8).fillCircle(hazard.x, hazard.y, hazard.radius * .37);
      } else if (hazard.kind === 'crate') {
        scenery.fillStyle(0x101711, .5).fillRect(hazard.x - hazard.length / 2 + 7, hazard.y - hazard.thickness / 2 + 8, hazard.length, hazard.thickness);
        const corners = [
          [hazard.x - hazard.length / 2, hazard.y - hazard.thickness / 2], [hazard.x + hazard.length / 2, hazard.y - hazard.thickness / 2],
          [hazard.x + hazard.length / 2, hazard.y + hazard.thickness / 2], [hazard.x - hazard.length / 2, hazard.y + hazard.thickness / 2],
        ].map(([px, py]) => { const dx = px - hazard.x, dy = py - hazard.y; return [hazard.x + dx * Math.cos(hazard.angle) - dy * Math.sin(hazard.angle), hazard.y + dx * Math.sin(hazard.angle) + dy * Math.cos(hazard.angle)]; });
        const points = corners.map(([x, y]) => ({ x, y }));
        scenery.fillStyle(0x755038, 1).fillPoints(points, true).lineStyle(4, 0xd7a16a, 1).strokePoints(points, true);
        scenery.lineStyle(3, 0x3c2b20, .9).lineBetween(corners[0][0], corners[0][1], corners[2][0], corners[2][1]).lineBetween(corners[1][0], corners[1][1], corners[3][0], corners[3][1]);
      } else if (hazard.kind === 'spike') {
        const r = hazard.radius;
        scenery.fillStyle(0x101711, .55).fillTriangle(hazard.x - r - 4, hazard.y + 8, hazard.x + 5, hazard.y - r - 8, hazard.x + r + 4, hazard.y + 8);
        scenery.fillStyle(0x838b80, 1).fillTriangle(hazard.x - r, hazard.y + r * .72, hazard.x, hazard.y - r, hazard.x + r, hazard.y + r * .72);
        scenery.fillStyle(0xd2d9c7, 1).fillTriangle(hazard.x - r * .42, hazard.y + 6, hazard.x, hazard.y - r * .76, hazard.x + r * .34, hazard.y + 6);
        scenery.lineStyle(3, 0xeff8dd, .75).lineBetween(hazard.x, hazard.y - r, hazard.x + r, hazard.y + r * .72).lineBetween(hazard.x + r, hazard.y + r * .72, hazard.x - r, hazard.y + r * .72);
      } else if (hazard.kind === 'rock') {
        // Drawn as a live whirlpool in updateRiverFx.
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

  pitWell(zone) {
    const point = this.pointAlongFlow((zone.start + zone.end) * .5 * this.flowLength);
    const side = zone.side === 'right' ? 1 : -1;
    const offset = COURSE.riverWidth / 2 + 45;
    return { x: point.x + Math.sin(point.angle) * offset * side, y: point.y - Math.cos(point.angle) * offset * side, side };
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

    const whirlpools = this.whirlpoolFx;
    whirlpools.clear();
    for (const [index, hazard] of COURSE.hazards.entries()) {
      if (hazard.kind !== 'rock') continue;
      const x = hazard.x, y = hazard.y;
      const pulse = .5 + .5 * Math.sin(time * .004 + index * 1.7);
      const radius = 130 + pulse * 10;
      whirlpools.fillStyle(0x063033, .65).fillCircle(x, y, radius);
      whirlpools.lineStyle(8, 0x2b7776, .85).strokeCircle(x, y, radius - 6);
      whirlpools.lineStyle(4, 0x71d7cc, .68).strokeCircle(x, y, radius * .72);
      whirlpools.lineStyle(3, 0xc6fff1, .44).strokeCircle(x, y, radius * .45);
      for (let arm = 0; arm < 6; arm++) {
        const points = [];
        const phase = arm * Math.PI / 3 - time * .0012;
        for (let step = 0; step <= 15; step++) {
          const t = step / 15;
          const r = radius * (.93 - t * .79);
          const angle = phase + t * 4.2;
          points.push({ x: x + Math.cos(angle) * r, y: y + Math.sin(angle) * r });
        }
        whirlpools.lineStyle(arm % 2 ? 4 : 6, arm % 2 ? 0x9cf0e2 : 0x56bdb4, .78);
        strokePath(whirlpools, points);
        const tip = points[13];
        drawArrow(whirlpools, tip.x, tip.y, Math.atan2(y - tip.y, x - tip.x), 0xe4fff7, .55);
      }
      whirlpools.fillStyle(0x03171b, .96).fillCircle(x, y, 28);
      whirlpools.lineStyle(6, 0x5fcac1, .85).strokeCircle(x, y, 22);
      whirlpools.fillStyle(0x010508, 1).fillCircle(x, y, 12);
      whirlpools.lineStyle(2, 0xffbf5b, .9).strokeCircle(x, y, 14);
      whirlpools.fillStyle(0xeafff9, .7).fillCircle(x + Math.cos(time * .002 + index) * 8, y + Math.sin(time * .002 + index) * 8, 2.5);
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
    for (const [wellIndex, zone] of COURSE.pitZones.entries()) {
      const well = this.pitWell(zone);
      const pulse = .5 + .5 * Math.sin(time * .003 + wellIndex * 1.8);
      const radius = 205 + pulse * 20;
      hell.fillStyle(0x76171b, .18 + pulse * .1).fillCircle(well.x, well.y, radius);
      hell.lineStyle(17 + pulse * 7, 0xff3c1c, .2 + pulse * .18).strokeCircle(well.x, well.y, radius - 17);
      hell.lineStyle(5, 0xffad48, .55 + pulse * .3).strokeCircle(well.x, well.y, radius - 34);
      for (let arm = 0; arm < 8; arm++) {
        const points = [];
        const phase = arm * Math.PI / 4 + time * .00085 * well.side;
        for (let step = 0; step <= 16; step++) {
          const t = step / 16;
          const r = radius * (.95 - t * .82);
          const angle = phase + t * 3.4 * well.side;
          points.push({ x: well.x + Math.cos(angle) * r, y: well.y + Math.sin(angle) * r });
        }
        hell.lineStyle(arm % 2 ? 4 : 6, arm % 2 ? 0x71dcd2 : 0xff9a3b, arm % 2 ? .57 : .72);
        strokePath(hell, points);
        const arrowPoint = points[13];
        drawArrow(hell, arrowPoint.x, arrowPoint.y, Math.atan2(well.y - arrowPoint.y, well.x - arrowPoint.x), 0xe6fff5, .7);
      }
      hell.fillStyle(0x180b12, .9).fillCircle(well.x, well.y, 30 + pulse * 3);
      hell.lineStyle(8, 0xff4b20, .88).strokeCircle(well.x, well.y, 23 + pulse * 2);
      hell.fillStyle(0x030509, .98).fillCircle(well.x, well.y, 11 + pulse);
      hell.lineStyle(3, 0xffd36a, .75).strokeCircle(well.x, well.y, 14 + pulse);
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
    this.raft.setVisible(true);
    this.renderRaft(state);
    this.renderMovingPlank(state);
    if (state.impact && state.impact.id !== this.impactSeen) {
      this.impactSeen = state.impact.id;
      this.impactData = { ...state.impact, start: this.time.now, dead: state.status === 'wrecked' };
    }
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
      const tagRadius = state.boatType === 'longboat' ? 27 : 71;
      tag.container.setPosition(state.boat.x + Math.cos(angle) * tagRadius, state.boat.y + Math.sin(angle) * tagRadius);
      tag.container.setAlpha(avatar.alive ? 1 : .55);
    });
  }

  update() {
    if (!this.lastState) return;
    this.updateRiverFx(this.time.now);
    this.cameraTarget.setPosition(this.lastState.boat.x, this.lastState.boat.y);
    this.updateImpactFx();
  }

  renderMovingPlank(state) {
    this.movingPlankFx.clear();
    const hazard = state.hazards?.find((item) => item.kind === 'moving-plank');
    if (hazard) drawPlank(this.movingPlankFx, hazard);
  }

  updateImpactFx() {
    const g = this.impactFx;
    g.clear();
    if (!this.impactData) return;
    const age = (this.time.now - this.impactData.start) / 1000;
    if (this.impactData.kind === 'pit' || this.impactData.kind === 'whirlpool') {
      if (age > 1.8) { this.raft.setVisible(false); this.impactData = null; return; }
      this.raft.setVisible(age < 1.15);
      const { x, y } = this.impactData;
      const fade = Math.max(.15, 1 - age / 2.1);
      const core = Math.min(20, 4 + age * 17);
      g.fillStyle(0x50131b, .45 * fade).fillCircle(x, y, 58 + age * 18);
      g.lineStyle(9, 0x4bd0c7, .65 * fade).strokeCircle(x, y, 54 + age * 17);
      g.lineStyle(5, 0xff6826, .88 * fade).strokeCircle(x, y, 38 + age * 15);
      for (let arm = 0; arm < 7; arm++) {
        const points = [];
        const phase = arm * Math.PI * 2 / 7 - age * 5;
        for (let step = 0; step <= 10; step++) {
          const t = step / 10;
          const radius = 54 * (1 - t) + core;
          const angle = phase + t * 3.2;
          points.push({ x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius });
        }
        g.lineStyle(4, arm % 2 ? 0x77eee1 : 0xffa144, .9 * fade);
        strokePath(g, points);
      }
      g.fillStyle(0x080910, .98).fillCircle(x, y, core);
      g.lineStyle(3, 0xffd36a, .88 * fade).strokeCircle(x, y, core + 4);
      return;
    }
    this.raft.setVisible(true);
    if (age > (this.impactData.dead ? 1.8 : .72)) { this.impactData = null; return; }
    const { x, y, dead } = this.impactData;
    const fade = Math.max(0, 1 - age / (dead ? 1.8 : .72));
    if (dead) {
      g.fillStyle(0x200b13, .6 * fade).fillCircle(x, y, 88 + age * 28);
      for (let i = 0; i < 14; i++) {
        const angle = i * Math.PI * 2 / 14 + age * .5;
        const inner = 12 + age * 55, outer = inner + 22 + (i % 3) * 8;
        const ix = x + Math.cos(angle) * inner, iy = y + Math.sin(angle) * inner;
        const ox = x + Math.cos(angle) * outer, oy = y + Math.sin(angle) * outer;
        g.lineStyle(6 - age * 2, i % 2 ? 0xffe16a : 0xff4b1d, fade).lineBetween(ix, iy + 8, ox, oy - 8);
        g.fillStyle(0xffa53f, fade).fillTriangle(ox, oy - 9, ox - 7, oy + 6, ox + 7, oy + 6);
      }
      g.lineStyle(5, 0xffcb62, .9 * fade).strokeCircle(x, y, 40 + age * 60);
    } else {
      g.lineStyle(8 * fade, 0xe7fff9, .85 * fade).strokeCircle(x, y, 13 + age * 70);
      g.lineStyle(4 * fade, 0x55d6d0, .8 * fade).strokeCircle(x, y, 24 + age * 88);
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4 + age;
        const r = 20 + age * 90;
        g.fillStyle(0xeaffff, fade).fillCircle(x + Math.cos(a) * r, y + Math.sin(a) * r, 3 + fade * 3);
      }
    }
  }

  renderRaft(state) {
    const g = this.raft;
    g.clear();
    const { x, y, angle } = state.boat;
    if (state.boatType === 'longboat') {
      const local = [[-21.6, -7.2], [-16.8, -9], [15, -9], [21.6, 0], [15, 9], [-16.8, 9], [-21.6, 7.2]];
      const world = local.map(([lx, ly]) => ({ x: x + lx * Math.cos(angle) - ly * Math.sin(angle), y: y + lx * Math.sin(angle) + ly * Math.cos(angle) }));
      g.fillStyle(0x03100e, .45).fillEllipse(x + 1.2, y + 2.4, 53, 22);
      g.fillStyle(0x463121, 1).fillPoints(world, true);
      g.lineStyle(5, 0x2c2119, 1).strokePoints(world, true);
      g.lineStyle(3, 0xe2b979, .95).strokePoints(world, true);
      const inner = [[-15.6, -4.2], [12, -4.2], [16.8, 0], [12, 4.2], [-15.6, 4.2]].map(([lx, ly]) => ({ x: x + lx * Math.cos(angle) - ly * Math.sin(angle), y: y + lx * Math.sin(angle) + ly * Math.cos(angle) }));
      g.fillStyle(0x9c6a3f, 1).fillPoints(inner, true);
      g.lineStyle(1.5, 0xf3d49a, .75).lineBetween(x - Math.cos(angle) * 14, y - Math.sin(angle) * 14, x + Math.cos(angle) * 14, y + Math.sin(angle) * 14);
      g.fillStyle(0xe5c087, 1).fillCircle(x + Math.cos(angle) * 20, y + Math.sin(angle) * 20, 2.2);
      state.avatars.forEach((avatar, index) => {
        const color = COLORS[index % COLORS.length];
        const side = index % 2 ? 1 : -1;
        const outX = -Math.sin(angle) * side, outY = Math.cos(angle) * side;
        if (avatar.thrusting && avatar.alive) {
          const strokeSign = avatar.stroke === 'back' ? -1 : 1;
          const alongX = Math.cos(angle) * strokeSign, alongY = Math.sin(angle) * strokeSign;
          g.lineStyle(2, 0x442d20, 1).lineBetween(avatar.x - alongX * 3, avatar.y - alongY * 3, avatar.x + alongX * 10 + outX * 8.5, avatar.y + alongY * 10 + outY * 8.5);
          g.fillStyle(0xa9f6ea, .48).fillEllipse(avatar.x + outX * 11 + alongX * 8.5, avatar.y + outY * 11 + alongY * 8.5, 8, 3);
        } else {
          g.lineStyle(1.5, 0x523c2a, .9).lineBetween(avatar.x, avatar.y, avatar.x + outX * 8.5, avatar.y + outY * 8.5);
        }
        g.lineStyle(1, 0x17231e, 1).strokeCircle(avatar.x, avatar.y, 4);
        g.fillStyle(avatar.alive ? color : 0x5d6860, 1).fillCircle(avatar.x, avatar.y, 3);
        g.fillStyle(0x17302a, 1).fillCircle(avatar.x + Math.cos(angle) * 1.1, avatar.y + Math.sin(angle) * 1.1, .8);
      });
      return;
    }
    const radius = 25;
    g.fillStyle(0x03100e, .42).fillEllipse(x + 4, y + 7, radius * 2.25, radius * 1.62);
    g.fillStyle(0x95613c, 1).fillCircle(x, y, radius + 4);
    g.lineStyle(3, 0x503923, 1).strokeCircle(x, y, radius + 2);
    g.fillStyle(0xc89355, 1).fillCircle(x, y, radius - 2);
    g.lineStyle(2, 0xf2d08d, .8).strokeCircle(x, y, radius - 5);
    // Plank seams keep a round raft readable while the center stripe shows hull orientation.
    for (let index = 0; index < 8; index++) {
      const seam = angle + index * Math.PI / 4;
      const sx = x + Math.cos(seam) * 8, sy = y + Math.sin(seam) * 8;
      const ex = x + Math.cos(seam) * (radius - 7), ey = y + Math.sin(seam) * (radius - 7);
      g.lineStyle(1.5, 0x593c29, .65).lineBetween(sx, sy, ex, ey);
    }
    const noseX = x + Math.cos(angle) * (radius + 8), noseY = y + Math.sin(angle) * (radius + 8);
    drawArrow(g, x, y, angle, 0xfff0bd, .74);
    g.fillStyle(0x14302a, 1).fillCircle(noseX, noseY, 3);

    state.avatars.forEach((avatar, index) => {
      const color = COLORS[index % COLORS.length];
      const seatX = avatar.x, seatY = avatar.y;
      const awayAngle = Math.atan2(seatY - y, seatX - x);
      if (avatar.thrusting && avatar.alive) {
        const pulse = 8 + (Math.sin(this.time.now * .035 + index) + 1) * 4;
        const tipX = seatX + Math.cos(awayAngle) * (12 + pulse), tipY = seatY + Math.sin(awayAngle) * (12 + pulse);
        const midX = seatX + Math.cos(awayAngle) * 10, midY = seatY + Math.sin(awayAngle) * 10;
        const sideX = Math.cos(awayAngle + Math.PI / 2) * 4.5, sideY = Math.sin(awayAngle + Math.PI / 2) * 4.5;
        g.fillStyle(0x99ffe0, .96).fillTriangle(tipX, tipY, midX + sideX, midY + sideY, midX - sideX, midY - sideY);
        g.fillStyle(0xf5f7bd, .7).fillCircle(seatX + Math.cos(awayAngle) * 6, seatY + Math.sin(awayAngle) * 6, 4);
      }
      g.lineStyle(1.5, 0x14251f, 1).strokeCircle(seatX, seatY, 8);
      g.fillStyle(avatar.alive ? color : 0x5d6860, 1).fillCircle(seatX, seatY, 6.8);
      const eyeX = seatX - Math.cos(awayAngle) * 3, eyeY = seatY - Math.sin(awayAngle) * 3;
      g.fillStyle(0x17302a, 1).fillCircle(eyeX, eyeY, 1.8);
      g.fillStyle(0xeaf3e9, 1).fillCircle(seatX, seatY, 1.5);
      g.lineStyle(1.5, color, avatar.thrusting ? 1 : .32).strokeCircle(seatX, seatY, 10);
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
    const hullLifeEnabled = state.hullLifeEnabled !== false;
    const life = Math.max(0, Math.min(100, Number(state.hullLife ?? 100)));
    $('life-value').textContent = hullLifeEnabled ? `${Math.ceil(life)}%` : 'OFF';
    $('life-bar').style.width = hullLifeEnabled ? `${life}%` : '100%';
    $('life-bar').style.backgroundColor = !hullLifeEnabled ? '#61766d' : life > 60 ? '#80ebc5' : life > 30 ? '#f2c35d' : '#ff7775';
    $('life-value').style.color = !hullLifeEnabled ? '#83958c' : life > 60 ? '#80ebc5' : life > 30 ? '#f2c35d' : '#ff7775';
    if (state.status === 'wrecked') $('run-label').textContent = state.impact?.kind === 'pit' ? 'LAVA DROP · CREW OUT' : 'HULL DESTROYED · CREW OUT';
    else if (state.status === 'finished') $('run-label').textContent = 'FINISH CROSSED';
    else if (state.status === 'timedout') $('run-label').textContent = 'TIME EXPIRED · CREW OUT';
    else if (hullLifeEnabled && life <= 30) $('run-label').textContent = 'HULL CRITICAL · PROTECT THE BOAT';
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
