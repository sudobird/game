import * as planck from 'planck';
import { COURSE } from './shared/course.js';

const SCALE = 100;
const BOAT_RADIUS_PX = 23;
const LONGBOAT_LENGTH_PX = 43.2;
const LONGBOAT_WIDTH_PX = 18;
const MAX_HULL_LIFE = 100;
const WHIRLPOOL_PULL_RADIUS_PX = 155;
const WHIRLPOOL_CORE_RADIUS_PX = 12;
const HULL_REPAIR_DELAY = 1.8;
const HULL_REPAIR_RATE = 4;
const FIXED_STEP = 1 / 60;
const MAX_STEPS_PER_FRAME = 8;
const MAX_SPEED = 4.1;
const THRUST_FORCE = 0.82;
const WATER_RESPONSE = 0.74;
const WATER_YAW = 0.032;
const MIN_CREW = 2;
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

function coursePointAtProgress(progress) {
  const target = clamp(progress, 0, 1) * CENTERLINE_LENGTH;
  for (let index = 0; index < CENTERLINE_DISTANCE.length - 1; index++) {
    if (target > CENTERLINE_DISTANCE[index + 1]) continue;
    const a = COURSE.centerline[index], b = COURSE.centerline[index + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const t = clamp((target - CENTERLINE_DISTANCE[index]) / length, 0, 1);
    return { x: a.x + dx * t, y: a.y + dy * t, tangent: { x: dx / length, y: dy / length } };
  }
  const last = COURSE.centerline.at(-1), before = COURSE.centerline.at(-2);
  const dx = last.x - before.x, dy = last.y - before.y, length = Math.hypot(dx, dy) || 1;
  return { x: last.x, y: last.y, tangent: { x: dx / length, y: dy / length } };
}

function pitWell(zone) {
  const point = coursePointAtProgress((zone.start + zone.end) / 2);
  const side = zone.side === 'right' ? 1 : -1;
  const offset = COURSE.riverWidth / 2 + 45;
  return {
    x: point.x + point.tangent.y * offset * side,
    y: point.y - point.tangent.x * offset * side,
    side,
  };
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
  const boatTypeOption = options.boatType === 'longboat' ? 'longboat' : 'raft';
  const seats = clamp(Math.floor(crewSize), boatTypeOption === 'longboat' ? 2 : MIN_CREW, MAX_CREW);
  const currentEnabled = options.flowMode !== 'rapids-only';
  const hullLifeEnabled = options.hullLifeEnabled !== false;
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
  let impactId;
  let impact;
  let previousFinishSide;
  let previousFinishPosition;
  let boatType;
  let hullLife;
  let lastImpactTime;
  let simulation;

  function initialise() {
    world = new planck.World({ gravity: vec(0, 0) });
    const bankOptions = { friction: 0.12, restitution: 0.62 };
    const [leftBank, rightBank] = makeBankLines();
    edgeBody(world, leftBank, bankOptions);
    edgeBody(world, rightBank, bankOptions);

    hazardRecords = [];
    for (const hazard of COURSE.hazards) {
      const moving = hazard.kind === 'moving-plank';
      const kind = hazard.kind === 'rock' ? 'whirlpool' : hazard.kind;
      const body = world.createBody({ type: moving ? 'kinematic' : 'static', position: worldPoint(hazard) });
      body.setUserData({ kind, id: hazard.id });
      if (hazard.kind !== 'rock') {
        const dangerous = hazard.kind === 'spike';
        const shape = hazard.kind === 'plank' || moving
          ? planck.Box(hazard.length / (2 * SCALE), hazard.thickness / (2 * SCALE))
          : hazard.kind === 'crate'
            ? planck.Box(hazard.length / (2 * SCALE), hazard.thickness / (2 * SCALE))
            : hazard.kind === 'spike'
              ? planck.Polygon([vec(0, -hazard.radius / SCALE), vec(hazard.radius / SCALE, hazard.radius / SCALE), vec(-hazard.radius / SCALE, hazard.radius / SCALE)])
              : planck.Circle(hazard.radius / SCALE);
        const fixture = body.createFixture(shape, {
          isSensor: false,
          friction: hazard.kind.includes('plank') || hazard.kind === 'crate' ? 0.68 : hazard.kind === 'backwash' ? 0.18 : 0.3,
          restitution: dangerous ? 0.18 : hazard.kind.includes('plank') ? 0.48 : hazard.kind === 'backwash' ? 0.96 : 0.72,
        });
        fixture.setUserData({ kind, id: hazard.id });
      }
      if (hazard.angle) body.setAngle(hazard.angle);
      hazardRecords.push({ ...hazard, kind, body });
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
    boatType = options.boatType === 'longboat' ? 'longboat' : 'raft';
    const hullVertices = boatType === 'longboat'
      ? [vec(-.5, -.16), vec(-.38, -.2), vec(.35, -.2), vec(.5, 0), vec(.35, .2), vec(-.38, .2), vec(-.5, .16)].map((p) => vec(p.x * LONGBOAT_LENGTH_PX / SCALE, p.y * LONGBOAT_LENGTH_PX / SCALE))
      : Array.from({ length: 8 }, (_, index) => {
        const angle = index * Math.PI / 4;
        const radius = BOAT_RADIUS_PX * (index % 2 ? 0.985 : 1.015) / SCALE;
        return vec(Math.cos(angle) * radius, Math.sin(angle) * radius);
      });
    boat.createFixture(planck.Polygon(hullVertices), { density: 3.2, friction: 0.22, restitution: 0.22 });

    avatarState = Array.from({ length: seats }, (_, index) => ({
      id: index,
      seatAngle: -Math.PI / 2 + index * (Math.PI * 2 / seats),
      thrusting: false,
      stroke: null,
      alive: true,
    }));
    status = 'running';
    progress = 0;
    elapsed = 0;
    accumulator = 0;
    lastFlow = { x: 0, y: 0, strength: 0 };
    impactId = 0;
    impact = null;
    hullLife = MAX_HULL_LIFE;
    lastImpactTime = -10;
    previousFinishSide = finishSide(screenPoint(boat.getPosition()));
    previousFinishPosition = screenPoint(boat.getPosition());

    world.on('begin-contact', (contact) => {
      const a = contact.getFixtureA().getUserData();
      const b = contact.getFixtureB().getUserData();
      const hazard = (a?.kind ? a : null) || (b?.kind ? b : null);
      const fixtureA = contact.getFixtureA();
      const fixtureB = contact.getFixtureB();
      const boatBody = fixtureA.getBody().getUserData()?.type === 'boat'
        ? fixtureA.getBody()
        : fixtureB.getBody().getUserData()?.type === 'boat' ? fixtureB.getBody() : null;
      if (!boatBody || status !== 'running') return;
      const otherBody = boatBody === fixtureA.getBody() ? fixtureB.getBody() : fixtureA.getBody();
      const collisionKind = hazard?.kind || otherBody.getUserData()?.kind;
      if (!collisionKind || elapsed - lastImpactTime < .65) return;
      const damageByKind = { bank: 9, rock: 36, spike: 42, plank: 18, 'moving-plank': 20, crate: 17, bumper: 12, backwash: 8 };
      const speed = boatBody.getLinearVelocity().length();
      if (hullLifeEnabled) {
        hullLife = Math.max(0, hullLife - (damageByKind[collisionKind] || 10) - Math.min(8, speed * 1.5));
        lastImpactTime = elapsed;
      }
      const p = screenPoint(boatBody.getPosition());
      impact = { id: ++impactId, kind: hullLife <= 0 ? 'wreck' : collisionKind, x: p.x, y: p.y, life: hullLife };
      if (collisionKind === 'backwash') {
        const sample = riverSample(p);
        boatBody.applyLinearImpulse(vec(-sample.tangent.x * 0.24, -sample.tangent.y * 0.24), boatBody.getWorldCenter(), true);
      } else {
        boatBody.applyLinearImpulse(vec(-boatBody.getLinearVelocity().x * .08, -boatBody.getLinearVelocity().y * .08), boatBody.getWorldCenter(), true);
      }
      if (hullLifeEnabled && hullLife <= 0) {
        status = 'wrecked';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
      }
    });
  }

  function finishSide(position) {
    const before = COURSE.centerline[COURSE.centerline.length - 2];
    const gate = COURSE.finish;
    const dx = gate.x - before.x, dy = gate.y - before.y;
    const length = Math.hypot(dx, dy) || 1;
    return ((position.x - gate.x) * dx + (position.y - gate.y) * dy) / length;
  }

  function pushWaterAndThrust() {
    if (status !== 'running') return;
    const center = screenPoint(boat.getPosition());
    const sample = riverSample(center);
    const offsetX = center.x - sample.point.x;
    const offsetY = center.y - sample.point.y;
    const crossRiver = offsetX * sample.tangent.y - offsetY * sample.tangent.x;
    const bankRatio = Math.abs(crossRiver) / (COURSE.riverWidth / 2);
    // Sustained contact along a bank wears the hull down even when it does
    // not produce a fresh Box2D begin-contact event on every frame.
    if (hullLifeEnabled && Math.abs(crossRiver) >= COURSE.riverWidth / 2 + 36 && elapsed - lastImpactTime >= .65) {
      hullLife = Math.max(0, hullLife - 9 - Math.min(6, boat.getLinearVelocity().length()));
      lastImpactTime = elapsed;
      const p = screenPoint(boat.getPosition());
      impact = { id: ++impactId, kind: hullLife <= 0 ? 'wreck' : 'bank', x: p.x, y: p.y, life: hullLife };
      if (hullLife <= 0) {
        status = 'wrecked';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
        return;
      }
    }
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
    for (const hazard of hazardRecords) {
      if (hazard.kind !== 'whirlpool') continue;
      const dx = hazard.x - center.x, dy = hazard.y - center.y;
      const distance = Math.hypot(dx, dy);
      if (distance >= WHIRLPOOL_PULL_RADIUS_PX) continue;
      const envelope = 1 - distance / WHIRLPOOL_PULL_RADIUS_PX;
      const radial = .08 + envelope * envelope * 1.35;
      const swirl = envelope * .48 * (hazard.x < COURSE.width / 2 ? 1 : -1);
      const towardX = dx / (distance || 1), towardY = dy / (distance || 1);
      currentX += towardX * radial - towardY * swirl;
      currentY += towardY * radial + towardX * swirl;
      rapidPush = Math.max(rapidPush, radial);
    }
    for (const zone of COURSE.pitZones) {
      const well = pitWell(zone);
      const dx = well.x - center.x, dy = well.y - center.y;
      const distance = Math.hypot(dx, dy);
      const radius = 245;
      if (distance >= radius) continue;
      const envelope = 1 - distance / radius;
      const radialStrength = 0.12 + envelope * envelope * 2.25;
      const swirlStrength = envelope * 0.78;
      const towardX = dx / (distance || 1), towardY = dy / (distance || 1);
      const spin = well.side;
      currentX += towardX * radialStrength - towardY * swirlStrength * spin;
      currentY += towardY * radialStrength + towardX * swirlStrength * spin;
      rapidPush = Math.max(rapidPush, radialStrength);
    }
    for (const hazard of hazardRecords) {
      if (hazard.kind !== 'moving-plank') continue;
      const phase = elapsed / hazard.period * Math.PI * 2 + (hazard.phase || 0);
      const offset = Math.sin(phase) * hazard.travel;
      hazard.body.setPosition(worldPoint({ x: hazard.x + Math.cos(hazard.moveAngle) * offset, y: hazard.y + Math.sin(hazard.moveAngle) * offset }));
      hazard.body.setLinearVelocity(vec(Math.cos(hazard.moveAngle) * Math.cos(phase) * hazard.travel / hazard.period * Math.PI * 2 / SCALE, Math.sin(hazard.moveAngle) * Math.cos(phase) * hazard.travel / hazard.period * Math.PI * 2 / SCALE));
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

    for (const avatar of avatarState) {
      if (!avatar.alive || !avatar.thrusting) continue;
      const rowIndex = Math.floor(avatar.id / 2);
      const rowCount = Math.ceil(avatarState.length / 2);
      const seatLocal = boatType === 'longboat' ? vec((rowIndex - (rowCount - 1) / 2) * 0.25 * LONGBOAT_LENGTH_PX / SCALE, (avatar.id % 2 ? 1 : -1) * LONGBOAT_WIDTH_PX * .42 / SCALE) : vec(Math.cos(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE, Math.sin(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE);
      const forceLocal = boatType === 'longboat' ? vec((avatar.stroke === 'back' ? -1 : 1) * THRUST_FORCE * .75, 0) : vec(-Math.cos(avatar.seatAngle) * THRUST_FORCE, -Math.sin(avatar.seatAngle) * THRUST_FORCE);
      const force = boat.getWorldVector(forceLocal);
      const applicationPoint = boat.getWorldPoint(seatLocal);
      boat.applyForce(force, applicationPoint, true);
    }
  }

  function singleStep() {
    pushWaterAndThrust();
    world.step(FIXED_STEP, 8, 3);
    elapsed += FIXED_STEP;
    if (status === 'running' && hullLifeEnabled && elapsed - lastImpactTime >= HULL_REPAIR_DELAY && hullLife < MAX_HULL_LIFE) {
      hullLife = Math.min(MAX_HULL_LIFE, hullLife + FIXED_STEP * HULL_REPAIR_RATE);
    }
    if (status === 'running') {
      const velocity = boat.getLinearVelocity();
      const speed = velocity.length();
      if (speed > MAX_SPEED) boat.setLinearVelocity(vec(velocity.x * MAX_SPEED / speed, velocity.y * MAX_SPEED / speed));
      const position = screenPoint(boat.getPosition());
      const hitSideHellCore = COURSE.pitZones.some((zone) => {
        const well = pitWell(zone);
        return Math.hypot(position.x - well.x, position.y - well.y) <= WHIRLPOOL_CORE_RADIUS_PX;
      });
      const hitRockWhirlpoolCore = hazardRecords.some((hazard) => (
        hazard.kind === 'whirlpool' && Math.hypot(position.x - hazard.x, position.y - hazard.y) <= WHIRLPOOL_CORE_RADIUS_PX
      ));
      if (hitSideHellCore || hitRockWhirlpoolCore) {
        impact = { id: ++impactId, kind: hitRockWhirlpoolCore ? 'whirlpool' : 'pit', ...position };
        status = 'wrecked';
        avatarState.forEach((avatar) => { avatar.alive = false; avatar.thrusting = false; });
      }
      const currentFinishSide = finishSide(position);
      let crossedGate = false;
      if (previousFinishSide < 0 && currentFinishSide >= 0) {
        const fraction = -previousFinishSide / (currentFinishSide - previousFinishSide || 1);
        const crossing = { x: previousFinishPosition.x + (position.x - previousFinishPosition.x) * fraction, y: previousFinishPosition.y + (position.y - previousFinishPosition.y) * fraction };
        const before = COURSE.centerline[COURSE.centerline.length - 2];
        const dx = COURSE.finish.x - before.x, dy = COURSE.finish.y - before.y, length = Math.hypot(dx, dy) || 1;
        const lateral = Math.abs((crossing.x - COURSE.finish.x) * (-dy / length) + (crossing.y - COURSE.finish.y) * (dx / length));
        crossedGate = lateral <= COURSE.riverWidth / 2 - BOAT_RADIUS_PX * .55;
      }
      previousFinishSide = currentFinishSide;
      previousFinishPosition = position;
      if (status === 'running' && crossedGate) {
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
      const rowIndex = Math.floor(avatar.id / 2);
      const rowCount = Math.ceil(avatarState.length / 2);
      const local = boatType === 'longboat'
        ? vec((rowIndex - (rowCount - 1) / 2) * 0.25 * LONGBOAT_LENGTH_PX / SCALE, (avatar.id % 2 ? 1 : -1) * LONGBOAT_WIDTH_PX * .42 / SCALE)
        : vec(Math.cos(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE, Math.sin(avatar.seatAngle) * BOAT_RADIUS_PX * 0.72 / SCALE);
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
      boatType,
      hullLife,
      maxHullLife: MAX_HULL_LIFE,
      hullLifeEnabled,
      avatars,
      hazards: hazardRecords.map(({ body, ...hazard }) => ({ ...hazard, ...(hazard.kind === 'moving-plank' ? screenPoint(body.getPosition()) : {}) })),
      impact,
      flow: { ...lastFlow },
    };
  }

  function setThrust(avatarIndex, pressed) {
    const avatar = avatarState[avatarIndex];
    if (!avatar || status !== 'running' || !avatar.alive) return;
    avatar.thrusting = Boolean(pressed);
  }

  function setStroke(avatarIndex, direction, pressed) {
    const avatar = avatarState[avatarIndex];
    if (!avatar || status !== 'running' || !avatar.alive) return;
    avatar.stroke = pressed ? (direction === 'back' ? 'back' : 'forward') : null;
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
  simulation = { setThrust, setStroke, step, snapshot, reset: initialise };
  return simulation;
}
