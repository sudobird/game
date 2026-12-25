import * as planck from 'planck';
import { COURSE } from './shared/course.js';

const SCALE = 100;
const BOAT_RADIUS_PX = 31;
const FIXED_STEP = 1 / 60;
const MAX_STEPS_PER_FRAME = 8;
const MAX_SPEED = 4.1;
const THRUST_FORCE = 0.82;
const WATER_RESPONSE = 0.74;
const WATER_YAW = 0.032;
const MIN_CREW = 3;
const MAX_CREW = 6;

const vec = (x, y) => planck.Vec2(x, y);
const worldPoint = ({ x, y }) => vec(x / SCALE, y / SCALE);
const screenPoint = (point) => ({ x: point.x * SCALE, y: point.y * SCALE });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const CENTERLINE_DISTANCE = [0];
for (let index = 1; index < COURSE.centerline.length; index++) {
  const a = COURSE.centerline[index - 1], b = COURSE.centerline[index];
  CENTERLINE_DISTANCE.push(CENTERLINE_DISTANCE[index - 1] + Math.hypot(b.x - a.x, b.y - a.y));
}
const CENTERLINE_LENGTH = CENTERLINE_DISTANCE[CENTERLINE_DISTANCE.length - 1];

function riverSample(position) {
  let best = null;
  for (let index = 0; index < COURSE.centerline.length - 1; index++) {
    const a = COURSE.centerline[index];
    const b = COURSE.centerline[index + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy || 1;
    const t = clamp(((position.x - a.x) * dx + (position.y - a.y) * dy) / lengthSquared, 0, 1);
    const point = { x: a.x + dx * t, y: a.y + dy * t };
    const ex = position.x - point.x;
    const ey = position.y - point.y;
    const distanceSquared = ex * ex + ey * ey;
    if (!best || distanceSquared < best.distanceSquared) {
      const length = Math.sqrt(lengthSquared);
      best = {
        point,
        tangent: { x: dx / length, y: dy / length },
        distanceSquared,
        progress: (CENTERLINE_DISTANCE[index] + Math.sqrt(lengthSquared) * t) / CENTERLINE_LENGTH,
      };
    }
  }
  return best || { point: COURSE.start, tangent: { x: 0, y: 1 }, distanceSquared: 0, progress: 0 };
}

function edgeBody(world, points, fixtureOptions, kind = 'bank') {
  const body = world.createBody();
  body.setUserData({ kind });
  for (let index = 0; index < points.length - 1; index++) {
    body.createFixture(planck.Edge(worldPoint(points[index]), worldPoint(points[index + 1])), fixtureOptions);
  }
  return body;
}

function makeBankLines() {
  // Leave a broad, recoverable shelf outside the water. A raft can scrape and
  // rebound from it before reaching the outer boundary.
  const halfWidth = COURSE.riverWidth / 2 + 70;
  const left = [];
  const right = [];
  const line = COURSE.centerline;
  for (let index = 0; index < line.length; index++) {
    const previous = line[Math.max(0, index - 1)];
    const next = line[Math.min(line.length - 1, index + 1)];
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    left.push({ x: line[index].x + nx * halfWidth, y: line[index].y + ny * halfWidth });
    right.push({ x: line[index].x - nx * halfWidth, y: line[index].y - ny * halfWidth });
  }
  return [left, right];
}

export function createSimulation(crewSize = MIN_CREW, options = {}) {
  const seats = clamp(Math.floor(crewSize), MIN_CREW, MAX_CREW);
  const currentEnabled = options.flowMode !== 'rapids-only';
  const timeLimitSeconds = clamp(Math.floor(Number(options.timeLimit) || 180), 60, 600);
  let world;
  let boat;
  let avatarState;
  let status;
  let progress;
  let elapsed;
  let accumulator;
  let lastFlow;
  let hazardRecords;
  let simulation;

  function initialise() {
    world = new planck.World({ gravity: vec(0, 0) });
    const bankOptions = { friction: 0.12, restitution: 0.62 };
    const [leftBank, rightBank] = makeBankLines();
    edgeBody(world, leftBank, bankOptions);
    edgeBody(world, rightBank, bankOptions);

    hazardRecords = [];
    for (const hazard of COURSE.hazards) {
      const body = world.createBody({ position: worldPoint(hazard) });
      const dangerous = hazard.kind === 'rock';
      const shape = hazard.kind === 'plank'
        ? planck.Box(hazard.length / (2 * SCALE), hazard.thickness / (2 * SCALE))
        : planck.Circle(hazard.radius / SCALE);
      const fixture = body.createFixture(shape, {
        isSensor: false,
        friction: hazard.kind === 'plank' ? 0.68 : hazard.kind === 'backwash' ? 0.18 : 0.3,
        restitution: dangerous ? 0.18 : hazard.kind === 'plank' ? 0.48 : hazard.kind === 'backwash' ? 0.96 : 0.86,
      });
      fixture.setUserData({ kind: hazard.kind, id: hazard.id });
      if (hazard.angle) body.setAngle(hazard.angle);
      hazardRecords.push({ ...hazard, body });
    }

    const boatOptions = {
      type: 'dynamic',
      position: worldPoint(COURSE.start),
      angle: COURSE.start.angle || 0,
      linearDamping: 0.12,
      angularDamping: 0.5,
    };
    boat = world.createBody(boatOptions);
    boat.setUserData({ type: 'boat' });
    const hullVertices = [];
    for (let index = 0; index < 8; index++) {
      const angle = index * Math.PI / 4;
      const radius = BOAT_RADIUS_PX * (index % 2 ? 0.985 : 1.015) / SCALE;
      hullVertices.push(vec(Math.cos(angle) * radius, Math.sin(angle) * radius));
    }
    boat.createFixture(planck.Polygon(hullVertices), { density: 3.2, friction: 0.22, restitution: 0.22 });

    avatarState = Array.from({ length: seats }, (_, index) => ({
      id: index,
      seatAngle: -Math.PI / 2 + index * (Math.PI * 2 / seats),
      thrusting: false,
      alive: true,
    }));
    status = 'running';
    progress = 0;
    elapsed = 0;
    accumulator = 0;
    lastFlow = { x: 0, y: 0, strength: 0 };

    world.on('begin-contact', (contact) => {
      const a = contact.getFixtureA().getUserData();
      const b = contact.getFixtureB().getUserData();
      const hazard = (a?.kind ? a : null) || (b?.kind ? b : null);
      const fixtureA = contact.getFixtureA();
      const fixtureB = contact.getFixtureB();
      const boatBody = fixtureA.getBody().getUserData()?.type === 'boat'
        ? fixtureA.getBody()
        : fixtureB.getBody().getUserData()?.type === 'boat' ? fixtureB.getBody() : null;
      if (hazard?.kind === 'rock' && status === 'running') {
        status = 'wrecked';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
      } else if (hazard?.kind === 'backwash' && boatBody && status === 'running') {
        const sample = riverSample(screenPoint(boatBody.getPosition()));
        const shove = vec(-sample.tangent.x * 0.24, -sample.tangent.y * 0.24);
        boatBody.applyLinearImpulse(shove, boatBody.getWorldCenter(), true);
      }
    });
  }

  function pushWaterAndThrust() {
    if (status !== 'running') return;
    const center = screenPoint(boat.getPosition());
    const sample = riverSample(center);
    const offsetX = center.x - sample.point.x;
    const offsetY = center.y - sample.point.y;
    const crossRiver = offsetX * sample.tangent.y - offsetY * sample.tangent.x;
    const bankRatio = Math.abs(crossRiver) / (COURSE.riverWidth / 2);
    // The main chute is fast, but the water slackens at the lava edge. An
    // inward shear there makes riding the bank a poor substitute for steering.
    const speed = currentEnabled ? 0.42 + (1 - clamp(bankRatio, 0, 1)) * 0.53 : 0;
    const side = Math.sign(crossRiver);
    const edgeShear = currentEnabled ? side * clamp((bankRatio - 0.32) * 0.72, 0, 0.56) : 0;
    let currentX = sample.tangent.x * speed - sample.tangent.y * edgeShear;
    let currentY = sample.tangent.y * speed + sample.tangent.x * edgeShear;
    let rapidPush = 0;
    for (const rapid of COURSE.rapids) {
      const dx = center.x - rapid.x;
      const dy = center.y - rapid.y;
      const distance = Math.hypot(dx, dy);
      if (distance >= rapid.radius) continue;
      const envelope = 1 - distance / rapid.radius;
      const pulse = 0.76 + 0.24 * Math.sin(elapsed * 2.1 + rapid.x * 0.013);
      const amount = rapid.push * envelope * pulse;
      currentX += Math.cos(rapid.angle) * amount;
      currentY += Math.sin(rapid.angle) * amount;
      rapidPush = Math.max(rapidPush, amount);
    }
    const desiredVelocity = vec(currentX, currentY);
    const velocity = boat.getLinearVelocity();
    const waterForce = vec(
      (desiredVelocity.x - velocity.x) * WATER_RESPONSE,
      (desiredVelocity.y - velocity.y) * WATER_RESPONSE,
    );
    boat.applyForceToCenter(waterForce, true);

    // The river bends turn the hull through a gentle current torque. Thrust itself never applies torque.
    const heading = vec(Math.cos(boat.getAngle()), Math.sin(boat.getAngle()));
    const flowMagnitude = Math.hypot(currentX, currentY);
    const flowYaw = flowMagnitude > 0
      ? heading.x * (currentY / flowMagnitude) - heading.y * (currentX / flowMagnitude)
      : 0;
    boat.applyTorque(flowYaw * WATER_YAW * Math.min(1, flowMagnitude) - boat.getAngularVelocity() * 0.009, true);
    lastFlow = { x: currentX, y: currentY, strength: Math.hypot(currentX, currentY), rapid: rapidPush };
    progress = Math.max(progress, sample.progress);

    const seatRadius = BOAT_RADIUS_PX * 0.72 / SCALE;
    for (const avatar of avatarState) {
      if (!avatar.alive || !avatar.thrusting) continue;
      const seatLocal = vec(Math.cos(avatar.seatAngle) * seatRadius, Math.sin(avatar.seatAngle) * seatRadius);
      const forceLocal = vec(-Math.cos(avatar.seatAngle) * THRUST_FORCE, -Math.sin(avatar.seatAngle) * THRUST_FORCE);
      const force = boat.getWorldVector(forceLocal);
      const applicationPoint = boat.getWorldPoint(seatLocal);
      boat.applyForce(force, applicationPoint, true);
    }
  }

  function singleStep() {
    pushWaterAndThrust();
    world.step(FIXED_STEP, 8, 3);
    elapsed += FIXED_STEP;
    if (status === 'running') {
      const velocity = boat.getLinearVelocity();
      const speed = velocity.length();
      if (speed > MAX_SPEED) boat.setLinearVelocity(vec(velocity.x * MAX_SPEED / speed, velocity.y * MAX_SPEED / speed));
      const position = screenPoint(boat.getPosition());
      const sample = riverSample(position);
      const offsetX = position.x - sample.point.x;
      const offsetY = position.y - sample.point.y;
      const crossRiver = offsetX * sample.tangent.y - offsetY * sample.tangent.x;
      const pitDepth = COURSE.riverWidth / 2 + BOAT_RADIUS_PX;
      const inPitZone = COURSE.pitZones.some((zone) => (
        sample.progress >= zone.start && sample.progress <= zone.end
        && (zone.side === 'right' ? crossRiver : -crossRiver) >= pitDepth
      ));
      if (inPitZone) {
        status = 'wrecked';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
      }
      const finishDistance = Math.hypot(position.x - COURSE.finish.x, position.y - COURSE.finish.y);
      if (status === 'running' && (progress >= 0.985 || finishDistance <= COURSE.finish.radius)) {
        status = 'finished';
        avatarState.forEach((avatar) => { avatar.thrusting = false; });
      } else if (status === 'running' && elapsed >= timeLimitSeconds) {
        status = 'timedout';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
      }
    }
  }

  function snapshot() {
    const position = screenPoint(boat.getPosition());
    const velocity = boat.getLinearVelocity();
    const avatars = avatarState.map((avatar) => {
      const local = vec(Math.cos(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE, Math.sin(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE);
      const worldPosition = screenPoint(boat.getWorldPoint(local));
      return { ...avatar, x: worldPosition.x, y: worldPosition.y };
    });
    return {
      status,
      progress: Math.round(progress * 1000) / 10,
      elapsed,
      timeLimit: timeLimitSeconds,
      timeLeft: Math.max(0, timeLimitSeconds - elapsed),
      flowMode: currentEnabled ? 'full' : 'rapids-only',
      boat: { x: position.x, y: position.y, angle: boat.getAngle(), vx: velocity.x * SCALE, vy: velocity.y * SCALE, angularVelocity: boat.getAngularVelocity() },
      avatars,
      hazards: hazardRecords.map(({ body, ...hazard }) => hazard),
      flow: { ...lastFlow },
    };
  }

  function setThrust(avatarIndex, pressed) {
    const avatar = avatarState[avatarIndex];
    if (!avatar || status !== 'running' || !avatar.alive) return;
    avatar.thrusting = Boolean(pressed);
  }

  function step(dt) {
    if (status !== 'running') return;
    accumulator = Math.min(accumulator + Math.max(0, dt), FIXED_STEP * MAX_STEPS_PER_FRAME);
    let count = 0;
    while (accumulator >= FIXED_STEP && count < MAX_STEPS_PER_FRAME) {
      singleStep();
      accumulator -= FIXED_STEP;
      count++;
    }
  }

  initialise();
  simulation = { setThrust, step, snapshot, reset: initialise };
  return simulation;
}
