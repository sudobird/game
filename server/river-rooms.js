import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { createSimulation } from '../games/river-raft/physics.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']);
const MAX_PLAYERS = 8;
const rooms = new Map();
const socketRooms = new WeakMap();
const cleanText = (value, fallback, max = 22) => {
  const clean = String(value ?? '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, max);
  return clean || fallback;
};
const makeCode = () => Array.from(randomBytes(6), (byte) => CODE_CHARS[byte % CODE_CHARS.length]).join('');

function send(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

function roomView(room) {
  return {
    type: 'raft:state',
    room: {
      code: room.code,
      phase: room.phase,
      adminId: room.adminId,
      settings: room.settings,
      players: [...room.players.values()].map(({ id, name }) => ({ id, name, admin: id === room.adminId })),
      thrusters: room.thrusters,
    },
    game: room.simulation?.snapshot() ?? null,
  };
}

function broadcast(room) {
  const state = roomView(room);
  for (const { socket } of room.players.values()) send(socket, state);
}

function error(socket, text) {
  send(socket, { type: 'raft:error', text });
}

function makePlayerId() {
  return randomBytes(8).toString('hex');
}

function createRoom(socket, name) {
  let roomCode = makeCode();
  while (rooms.has(roomCode)) roomCode = makeCode();
  const id = makePlayerId();
  const player = { id, name: cleanText(name, 'Captain'), socket };
  const room = {
    code: roomCode,
    adminId: id,
    players: new Map([[id, player]]),
    phase: 'lobby',
    settings: { flowMode: 'full', timeLimit: 180, boatType: 'raft', hullLifeEnabled: true },
    thrusters: Array.from({ length: 4 }, (_, index) => ({
      id: String(index), name: `Thruster ${index + 1}`, ownerId: null,
      key: ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'][index],
    })),
    simulation: null,
    lastTick: Date.now(),
    lastBroadcast: 0,
  };
  rooms.set(roomCode, room);
  socketRooms.set(socket, { room, playerId: id });
  send(socket, { type: 'raft:joined', code: roomCode, playerId: id, admin: true });
  broadcast(room);
}

function joinRoom(socket, message) {
  const code = String(message.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const room = rooms.get(code);
  if (!room) return error(socket, 'Room not found. Check the invite code.');
  if (room.phase !== 'lobby') return error(socket, 'That race has already started. Ask the admin to reset it.');
  if (room.players.size >= MAX_PLAYERS) return error(socket, 'That room is full.');
  const id = makePlayerId();
  const player = { id, name: cleanText(message.name, 'Crew member'), socket };
  room.players.set(id, player);
  socketRooms.set(socket, { room, playerId: id });
  send(socket, { type: 'raft:joined', code: room.code, playerId: id, admin: false });
  broadcast(room);
}

function configure(room, payload) {
  if (room.phase !== 'lobby' || !Array.isArray(payload.thrusters)) return;
  const boatType = payload.settings?.boatType === 'longboat' ? 'longboat' : 'raft';
  const count = Math.max(2, Math.min(6, Math.floor(Number(payload.count) || payload.thrusters.length)));
  room.thrusters = Array.from({ length: count }, (_, index) => {
    const input = payload.thrusters[index] || {};
    const ownerId = room.players.has(String(input.ownerId)) ? String(input.ownerId) : null;
    const key = ARROW_KEYS.has(input.key) ? input.key : null;
    const keyBack = ARROW_KEYS.has(input.keyBack) ? input.keyBack : null;
    return {
      id: String(index),
      name: cleanText(input.name, `Thruster ${index + 1}`, 24),
      ownerId,
      key,
      keyBack,
    };
  });
  if (payload.settings) {
    room.settings = {
      flowMode: payload.settings.flowMode === 'rapids-only' ? 'rapids-only' : 'full',
      boatType,
      hullLifeEnabled: payload.settings.hullLifeEnabled !== false,
      timeLimit: [120, 180, 240, 300].includes(Number(payload.settings.timeLimit)) ? Number(payload.settings.timeLimit) : room.settings.timeLimit,
    };
  }
  broadcast(room);
}

function startError(room) {
  const minCrew = 2;
  if (room.thrusters.length < minCrew || room.thrusters.length > 6) return `Choose between ${minCrew} and 6 ${room.settings.boatType === 'longboat' ? 'rowers' : 'thrusters'}.`;
  const counts = new Map();
  for (const thruster of room.thrusters) {
    if (!room.players.has(thruster.ownerId)) return `Assign ${thruster.name} to a player who is still in the room.`;
    if (!ARROW_KEYS.has(thruster.key)) return `Assign an arrow key to ${thruster.name}.`;
    const controls = room.settings.boatType === 'longboat' ? [thruster.key, thruster.keyBack] : [thruster.key];
    if (room.settings.boatType === 'longboat' && !ARROW_KEYS.has(thruster.keyBack)) return `Assign a reverse rowing key to ${thruster.name}.`;
    counts.set(thruster.ownerId, (counts.get(thruster.ownerId) || 0) + controls.length);
    if (counts.get(thruster.ownerId) > 4) return 'A player can control at most four arrow-key actions.';
  }
  const totalActions = room.settings.boatType === 'longboat' ? room.thrusters.length * 2 : room.thrusters.length;
  const requiredPlayers = Math.ceil(totalActions / 4);
  if (counts.size < requiredPlayers) return `${room.thrusters.length} thrusters need at least ${requiredPlayers} players.`;
  return '';
}

function start(room) {
  const invalid = startError(room);
  if (invalid) return invalid;
  room.simulation = createSimulation(room.thrusters.length, room.settings);
  room.phase = 'running';
  room.lastTick = Date.now();
  room.lastBroadcast = 0;
  broadcast(room);
  return '';
}

function handleRoomMessage(socket, message) {
  const membership = socketRooms.get(socket);
  if (message.type === 'raft:create') {
    if (membership) return error(socket, 'You are already in a raft room.');
    createRoom(socket, message.name);
    return;
  }
  if (message.type === 'raft:join') {
    if (membership) return error(socket, 'You are already in a raft room.');
    joinRoom(socket, message);
    return;
  }
  if (!membership) return error(socket, 'Create or join a room first.');
  const { room, playerId } = membership;
  const isAdmin = room.adminId === playerId;

  if (message.type === 'raft:configure') {
    if (!isAdmin) return error(socket, 'Only the admin can configure thrusters.');
    configure(room, message);
    return;
  }
  if (message.type === 'raft:start') {
    if (!isAdmin) return error(socket, 'Only the admin can start the race.');
    const invalid = start(room);
    if (invalid) error(socket, invalid);
    return;
  }
  if (message.type === 'raft:restart') {
    if (!isAdmin) return error(socket, 'Only the admin can restart the race.');
    if (room.phase !== 'finished') return error(socket, 'The race is still running.');
    const invalid = start(room);
    if (invalid) error(socket, invalid);
    return;
  }
  if (message.type === 'raft:stop') {
    if (!isAdmin) return error(socket, 'Only the admin can end the race.');
    if (room.phase === 'running') {
      room.phase = 'lobby';
      room.simulation = null;
      broadcast(room);
    }
    return;
  }
  if (message.type === 'raft:input') {
    if (room.phase !== 'running' || !room.simulation) return;
    const index = Number(message.index);
    const thruster = room.thrusters[index];
    if (!thruster || thruster.ownerId !== playerId) return;
    if (room.settings.boatType === 'longboat') {
      const direction = message.direction === 'back' ? 'back' : 'forward';
      if ((direction === 'forward' ? thruster.key : thruster.keyBack) !== message.key) return;
      room.simulation.setStroke(index, direction, message.pressed === true);
    } else {
      if (thruster.key !== message.key) return;
      room.simulation.setThrust(index, message.pressed === true);
    }
    return;
  }
  if (message.type === 'raft:leave') socket.close(1000, 'left raft room');
}

function disconnect(socket) {
  const membership = socketRooms.get(socket);
  if (!membership) return;
  socketRooms.delete(socket);
  const { room, playerId } = membership;
  if (playerId === room.adminId) {
    rooms.delete(room.code);
    for (const player of room.players.values()) {
      if (player.socket !== socket) {
        send(player.socket, { type: 'raft:closed', text: 'The admin closed the room.' });
        player.socket.close(1000, 'raft room closed');
      }
    }
    return;
  }
  const departedName = room.players.get(playerId)?.name || 'A player';
  room.players.delete(playerId);
  if (room.phase === 'running') {
    room.phase = 'lobby';
    room.simulation = null;
    error(room.players.get(room.adminId)?.socket, `${departedName} left; configure the crew and start again.`);
  }
  broadcast(room);
}

export function attachRiverRooms(wss) {
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (typeof message?.type !== 'string' || !message.type.startsWith('raft:')) return;
      handleRoomMessage(socket, message);
    });
    socket.on('close', () => disconnect(socket));
  });

  setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.phase !== 'running' || !room.simulation) continue;
      const dt = Math.min(.05, (now - room.lastTick) / 1000);
      room.lastTick = now;
      room.simulation.step(dt);
      const game = room.simulation.snapshot();
      if (game.status !== 'running') room.phase = 'finished';
      if (now - room.lastBroadcast >= 50 || room.phase === 'finished') {
        room.lastBroadcast = now;
        broadcast(room);
      }
    }
  }, 16);
}
