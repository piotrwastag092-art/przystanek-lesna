'use strict';
/* =====================================================================
   PRZYSTANEK LEŚNA 1.0.1
   Piotrek (deadpan, technika) + Marcin (emocjonalny, pasażerowie/bufet)
   + Lucyfer, kot-zawiadowca. 30 dni na uratowanie małej stacji.
   Czysty HTML/CSS/JS/Canvas, bez zależności. Działa na GitHub Pages
   i lokalnie z pliku. Grafiki w assets/ są opcjonalne — bez nich
   wszystko rysuje się kodem (fallback).
   Czyste funkcje (fizyka, graf torów, rozkład, zapis) są eksportowane
   dla harnessu Node (tests.js) przez guard module.exports na dole.
   ===================================================================== */

/* ============================ NARZĘDZIA ============================ */
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const dist2 = (x1, y1, x2, y2) => { const dx = x2 - x1, dy = y2 - y1; return dx * dx + dy * dy; };
const dist = (x1, y1, x2, y2) => Math.sqrt(dist2(x1, y1, x2, y2));
const TAU = Math.PI * 2;
function angLerp(a, b, t) { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return a + d * t; }
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const fmtTime = m => { m = ((Math.floor(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const fmtMoney = v => Math.round(v) + ' zł';
const key2 = (x, y) => x + ',' + y;
const parseKey = k => { const p = k.split(','); return { x: +p[0], y: +p[1] }; };

/* ============================ FIZYKA POCIĄGÓW ============================
   Prawdziwa, uproszczona fizyka kolejowa:
   - masa składu [t], moc [kW] -> siła pociągowa F = P/v (z limitem rozruchu),
   - hamowanie: żądane opóźnienie ograniczone przyczepnością koło-szyna
     a_max = μ·g; μ spada na deszczu, śniegu, lodzie i jesiennych liściach,
     więc droga hamowania realnie się wydłuża,
   - opór toczenia + aerodynamiczny, wpływ pochylenia toru. */
const GRAV = 9.81;
const ADHESION = { dry: 0.15, fog: 0.115, wind: 0.125, rain: 0.075, storm: 0.07, leaves: 0.045, snow: 0.06, ice: 0.03 };
function adhesionFor(weather, season) {
  let mu = ADHESION.dry;
  if (weather === 'rain') mu = ADHESION.rain;
  else if (weather === 'storm') mu = ADHESION.storm;
  else if (weather === 'snow') mu = ADHESION.snow;
  else if (weather === 'fog') mu = ADHESION.fog;
  else if (weather === 'wind') mu = ADHESION.wind;
  if (season === 'jesien' && (weather === 'rain' || weather === 'fog')) mu = Math.min(mu, ADHESION.leaves); // mokre liście
  if (season === 'zima' && weather === 'clear') mu = Math.min(mu, 0.10); // szron
  return mu;
}
/* Maksymalne opóźnienie hamowania [m/s²] przy danej przyczepności. */
function maxBrakeDecel(opts) {
  opts = opts || {};
  const mu = opts.mu != null ? opts.mu : adhesionFor(opts.weather || 'clear', opts.season || 'lato');
  const demand = opts.brakeDemand != null ? opts.brakeDemand : 0.85; // hamulec zespolony, skład osobowy
  return Math.min(demand, mu * GRAV);
}
/* Droga hamowania [m] z prędkości v [m/s] do zatrzymania (+ czas reakcji). */
function brakingDistance(v, opts) {
  opts = opts || {};
  if (v <= 0) return 0;
  const a = maxBrakeDecel(opts) + (opts.grade || 0) * GRAV; // grade>0 = pod górę, pomaga
  const reaction = opts.reaction != null ? opts.reaction : 1.0;
  return v * reaction + (v * v) / (2 * Math.max(0.05, a));
}
/* Poziom hamulca 0..1 potrzebny, by zatrzymać się na dystansie d [m]. */
function brakeLevelForStop(v, d, opts) {
  if (v <= 0.01) return 0;
  const usable = Math.max(1, d - v * 0.6);
  const need = (v * v) / (2 * usable);
  return clamp(need / maxBrakeDecel(opts), 0, 1);
}
const TRAIN_TYPES = {
  osobowy:  { name: 'Osobowy',        mass: 120, power: 1200, vmax: 27.8, wagons: 2, brakeDemand: 0.9,  color: '#b8452e', color2: '#e8e3d5' },
  towarowy: { name: 'Towarowy',       mass: 1400, power: 3000, vmax: 22.2, wagons: 6, brakeDemand: 0.55, color: '#3e5c50', color2: '#6b4a2f' },
  retro:    { name: 'Retro (parowy)', mass: 260, power: 900,  vmax: 16.7, wagons: 3, brakeDemand: 0.6,  color: '#22252a', color2: '#7a2e2e' },
  specjalny:{ name: 'Specjalny',      mass: 180, power: 1400, vmax: 25,   wagons: 3, brakeDemand: 0.85, color: '#2e4a7a', color2: '#d9c27a' }
};
/* Jeden krok fizyki pociągu. train: {type,speed [m/s],throttle 0..1,brake 0..1}
   Zwraca {accel, moved [m]} i aktualizuje train.speed. */
function trainPhysicsStep(train, dt, opts) {
  opts = opts || {};
  const spec = TRAIN_TYPES[train.type] || TRAIN_TYPES.osobowy;
  const massKg = (train.mass || spec.mass) * 1000;
  const v = Math.max(0, train.speed || 0);
  // Siła pociągowa: P/v, ograniczona przyczepnością i siłą rozruchową.
  const mu = opts.mu != null ? opts.mu : adhesionFor(opts.weather || 'clear', opts.season || 'lato');
  let tractive = 0;
  if (train.throttle > 0 && v < (train.vmax || spec.vmax)) {
    const powerW = (train.power || spec.power) * 1000 * train.throttle;
    tractive = Math.min(powerW / Math.max(2.5, v), 0.32 * massKg * GRAV, mu * massKg * GRAV * 0.9);
  }
  const drag = massKg * GRAV * 0.0016 + 14 * v * v * (1 + (train.wagons || spec.wagons) * 0.35); // toczenie + aero
  const gradeForce = massKg * GRAV * (opts.grade || 0);
  const brakeForce = (train.brake || 0) * maxBrakeDecel(Object.assign({}, opts, { brakeDemand: spec.brakeDemand })) * massKg;
  let accel = (tractive - drag - gradeForce - brakeForce) / massKg;
  if (v === 0 && accel < 0) accel = 0; // hamulec nie cofa pociągu
  let nv = v + accel * dt;
  if (nv < 0) nv = 0;
  if (train.brake > 0.05 && nv < 0.05 && train.throttle === 0) nv = 0;
  train.speed = nv;
  return { accel, moved: ((v + nv) / 2) * dt };
}

/* ============================ GRAF TORÓW (edytor) ============================
   Siatka komórek. Każda komórka toru ma porty N/E/S/W.
   Typy: straight, curve, switch (zwrotnica), crossing (skrzyżowanie),
   bridge, tunnel (jak straight, inny rysunek). Atrybuty: signal (semafor),
   roadCrossing (przejazd), name. Komórki nietorowe: platform, building,
   tree, house, river, road, station. */
const PORTS = { N: { dx: 0, dy: -1, x: 0.5, y: 0 }, E: { dx: 1, dy: 0, x: 1, y: 0.5 }, S: { dx: 0, dy: 1, x: 0.5, y: 1 }, W: { dx: -1, dy: 0, x: 0, y: 0.5 } };
const PORT_ORDER = ['N', 'E', 'S', 'W'];
const oppositePort = p => PORT_ORDER[(PORT_ORDER.indexOf(p) + 2) % 4];
const TRACK_TYPES = ['straight', 'curve', 'switch', 'crossing', 'bridge', 'tunnel'];
const isTrackCell = c => !!c && TRACK_TYPES.indexOf(c.type) >= 0;
function cellPorts(cell) {
  if (!cell) return [];
  const r = ((cell.rot || 0) % 4 + 4) % 4;
  switch (cell.type) {
    case 'straight': case 'bridge': case 'tunnel': return r % 2 === 0 ? ['W', 'E'] : ['N', 'S'];
    case 'curve': return [['N', 'E'], ['E', 'S'], ['S', 'W'], ['W', 'N']][r];
    case 'switch': return [['W', 'E', 'N'], ['N', 'S', 'E'], ['E', 'W', 'S'], ['S', 'N', 'W']][r];
    case 'crossing': return ['N', 'E', 'S', 'W'];
    default: return [];
  }
}
/* Długość odcinka wewnątrz komórki [komórki]: prosta=1, łuk=π/4. */
function segmentLengthCells(entry, exit) {
  return oppositePort(entry) === exit ? 1 : Math.PI / 4;
}
/* Punkt na odcinku entry->exit, t 0..1 (po długości). Zwraca {x,y,angle}
   we współrzędnych komórki (0..1). Łuki są ćwiartkami okręgu r=0,5. */
function segmentPoint(entry, exit, t) {
  const a = PORTS[entry], b = PORTS[exit];
  if (oppositePort(entry) === exit) {
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  const corner = { x: (entry === 'E' || exit === 'E') ? 1 : (entry === 'W' || exit === 'W') ? 0 : 0.5,
                   y: (entry === 'S' || exit === 'S') ? 1 : (entry === 'N' || exit === 'N') ? 0 : 0.5 };
  // Dla łuku narożnik to wspólny róg obu portów:
  corner.x = (a.x === 0.5) ? b.x : a.x;
  corner.y = (a.y === 0.5) ? b.y : a.y;
  const a0 = Math.atan2(a.y - corner.y, a.x - corner.x);
  let a1 = Math.atan2(b.y - corner.y, b.x - corner.x);
  let d = a1 - a0; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
  const ang = a0 + d * t;
  const dirSign = d >= 0 ? 1 : -1;
  return { x: corner.x + Math.cos(ang) * 0.5, y: corner.y + Math.sin(ang) * 0.5,
           angle: ang + dirSign * Math.PI / 2 };
}
/* Wybór wyjścia z komórki: prosto, chyba że zwrotnica ustawiona na odgałęzienie
   (cell.branch=true) albo trasa wymusza konkretny port (forcedExit). */
function chooseExit(cell, entry, forcedExit) {
  const ports = cellPorts(cell).filter(p => p !== entry);
  if (!ports.length) return null;
  if (forcedExit && ports.indexOf(forcedExit) >= 0) return forcedExit;
  const straight = oppositePort(entry);
  if (cell.type === 'switch' && cell.branch) {
    const branch = ports.find(p => p !== straight);
    if (branch) return branch;
  }
  if (ports.indexOf(straight) >= 0) return straight;
  return ports[0];
}
/* Buduje graf sąsiedztwa: klucz -> [{to, exitPort, entryPort, length}].
   Połączenie istnieje tylko, gdy sąsiad ma pasujący port naprzeciw. */
function buildTrackGraph(cells) {
  const graph = {};
  for (const k in cells) {
    const c = cells[k]; if (!isTrackCell(c)) continue;
    const { x, y } = parseKey(k);
    graph[k] = [];
    for (const p of cellPorts(c)) {
      const nk = key2(x + PORTS[p].dx, y + PORTS[p].dy);
      const n = cells[nk];
      if (isTrackCell(n) && cellPorts(n).indexOf(oppositePort(p)) >= 0) {
        graph[k].push({ to: nk, exitPort: p, entryPort: oppositePort(p) });
      }
    }
  }
  return graph;
}
/* BFS po stanie (komórka, port wejścia) — ścieżka pociągu do celu.
   Zwraca listę kroków {x,y,entry,exit} albo null. */
function findTrackPath(cells, start, goal) {
  // start: {x,y,entry} (entry = port, którym pociąg wjeżdża do komórki startowej)
  const startKey = key2(start.x, start.y);
  if (!isTrackCell(cells[startKey])) return null;
  const seen = {}; const queue = [{ x: start.x, y: start.y, entry: start.entry, path: [] }];
  seen[startKey + '|' + start.entry] = true;
  while (queue.length) {
    const cur = queue.shift();
    const cell = cells[key2(cur.x, cur.y)];
    for (const exit of cellPorts(cell)) {
      if (exit === cur.entry) continue;
      const step = { x: cur.x, y: cur.y, entry: cur.entry, exit };
      const path = cur.path.concat([step]);
      if (cur.x === goal.x && cur.y === goal.y) return path;
      const nx = cur.x + PORTS[exit].dx, ny = cur.y + PORTS[exit].dy;
      const nEntry = oppositePort(exit);
      const nCell = cells[key2(nx, ny)];
      if (!isTrackCell(nCell) || cellPorts(nCell).indexOf(nEntry) < 0) continue;
      const sk = key2(nx, ny) + '|' + nEntry;
      if (seen[sk]) continue;
      seen[sk] = true;
      queue.push({ x: nx, y: ny, entry: nEntry, path });
    }
  }
  return null;
}
/* Komórki toru przyległe do peronu/budynku stacji = miejsca zatrzymania. */
function stopCells(cells) {
  const stops = new Set();
  for (const k in cells) {
    const c = cells[k];
    if (c.type !== 'platform' && c.type !== 'station') continue;
    const { x, y } = parseKey(k);
    for (const p of PORT_ORDER) {
      const nk = key2(x + PORTS[p].dx, y + PORTS[p].dy);
      if (isTrackCell(cells[nk])) stops.add(nk);
    }
  }
  return stops;
}
/* Stan pociągu na grafie: {cx,cy,entry,exit,t} t = ułamek odcinka (po długości).
   advanceOnTrack przesuwa o distCells komórek; zwraca {moved, blocked, atEnd}.
   route: opcjonalna kolejka kroków z findTrackPath (wymusza wyjścia).
   onEnterCell(cx,cy) — callback przy wjeździe do nowej komórki. */
function advanceOnTrack(cells, st, distCells, route, onEnterCell) {
  let remaining = distCells, moved = 0, guard = 0;
  while (remaining > 1e-9 && guard++ < 10000) {
    const cell = cells[key2(st.cx, st.cy)];
    if (!isTrackCell(cell)) return { moved, blocked: true, atEnd: true };
    if (!st.exit) st.exit = chooseExit(cell, st.entry, route && route.length ? route[0].exit : null);
    if (!st.exit) return { moved, blocked: true, atEnd: true };
    const segLen = segmentLengthCells(st.entry, st.exit);
    const leftInSeg = (1 - st.t) * segLen;
    if (remaining < leftInSeg) {
      st.t += remaining / segLen; moved += remaining; remaining = 0;
    } else {
      // do końca odcinka -> następna komórka
      const nx = st.cx + PORTS[st.exit].dx, ny = st.cy + PORTS[st.exit].dy;
      const nEntry = oppositePort(st.exit);
      const nCell = cells[key2(nx, ny)];
      if (!isTrackCell(nCell) || cellPorts(nCell).indexOf(nEntry) < 0) {
        // kozioł oporowy / koniec toru: stań na granicy komórki
        moved += leftInSeg; st.t = 1;
        return { moved, blocked: true, atEnd: true };
      }
      moved += leftInSeg; remaining -= leftInSeg;
      if (route && route.length && route[0].x === st.cx && route[0].y === st.cy) route.shift();
      st.cx = nx; st.cy = ny; st.entry = nEntry; st.t = 0;
      st.exit = chooseExit(nCell, nEntry, route && route.length && route[0].x === nx && route[0].y === ny ? route[0].exit : null);
      if (onEnterCell) onEnterCell(nx, ny);
    }
  }
  return { moved, blocked: false, atEnd: false };
}
function trackStatePoint(st) {
  const p = segmentPoint(st.entry, st.exit || oppositePort(st.entry), clamp(st.t, 0, 1));
  return { x: st.cx + p.x, y: st.cy + p.y, angle: p.angle };
}
/* Dystans [komórki] do najbliższego punktu zatrzymania przed pociągiem:
   czerwony semafor (granica jego komórki), komórka przystankowa (jej środek,
   tylko gdy wantStop), koniec toru. Przeszukuje do maxCells. */
function lookaheadStopDistance(cells, st, opts) {
  opts = opts || {};
  const maxCells = opts.maxCells || 60;
  const stops = opts.stops || null;
  const sim = { cx: st.cx, cy: st.cy, entry: st.entry, exit: st.exit, t: st.t };
  const routeCopy = opts.route ? opts.route.slice() : null;
  let d = 0, guard = 0;
  // Przystanek w bieżącej komórce (środek minięty = już za późno, jedziemy dalej)
  while (d < maxCells && guard++ < 500) {
    const cell = cells[key2(sim.cx, sim.cy)];
    if (!isTrackCell(cell)) return { dist: d, reason: 'end' };
    if (!sim.exit) sim.exit = chooseExit(cell, sim.entry, routeCopy && routeCopy.length ? routeCopy[0].exit : null);
    if (!sim.exit) return { dist: d, reason: 'end' };
    const segLen = segmentLengthCells(sim.entry, sim.exit);
    if (opts.wantStop && stops && stops.has(key2(sim.cx, sim.cy)) && sim.t < 0.5 &&
        !(opts.skipStopKey === key2(sim.cx, sim.cy))) {
      return { dist: d + (0.5 - sim.t) * segLen, reason: 'station', key: key2(sim.cx, sim.cy) };
    }
    const left = (1 - sim.t) * segLen;
    const nx = sim.cx + PORTS[sim.exit].dx, ny = sim.cy + PORTS[sim.exit].dy;
    const nEntry = oppositePort(sim.exit);
    const nCell = cells[key2(nx, ny)];
    if (!isTrackCell(nCell) || cellPorts(nCell).indexOf(nEntry) < 0) {
      return { dist: d + left, reason: 'end' };
    }
    if (nCell.signal && nCell.signalRed && opts.respectSignals !== false) {
      return { dist: d + left, reason: 'signal', key: key2(nx, ny) };
    }
    d += left;
    if (routeCopy && routeCopy.length && routeCopy[0].x === sim.cx && routeCopy[0].y === sim.cy) routeCopy.shift();
    sim.cx = nx; sim.cy = ny; sim.entry = nEntry; sim.t = 0;
    sim.exit = chooseExit(nCell, nEntry, routeCopy && routeCopy.length && routeCopy[0].x === nx && routeCopy[0].y === ny ? routeCopy[0].exit : null);
  }
  return { dist: Infinity, reason: 'clear' };
}

/* ============================ ROZKŁAD JAZDY ============================ */
const SEASONS = ['wiosna', 'lato', 'jesien', 'zima'];
const SEASON_NAMES = { wiosna: 'wiosna', lato: 'lato', jesien: 'jesień', zima: 'zima' };
function seasonForDay(day) { return SEASONS[Math.min(3, Math.floor((day - 1) / 7))]; }
function weatherForDay(day, seed) {
  const rng = mulberry32(hashSeed('pogoda:' + seed + ':' + day));
  const season = seasonForDay(day);
  const r = rng();
  if (season === 'zima') return r < 0.42 ? 'snow' : r < 0.55 ? 'fog' : r < 0.65 ? 'wind' : 'clear';
  if (season === 'jesien') return r < 0.34 ? 'rain' : r < 0.5 ? 'fog' : r < 0.62 ? 'wind' : 'clear';
  if (season === 'wiosna') return r < 0.26 ? 'rain' : r < 0.36 ? 'fog' : r < 0.46 ? 'wind' : 'clear';
  return r < 0.16 ? 'rain' : r < 0.24 ? 'storm' : r < 0.32 ? 'wind' : 'clear';
}
const DESTINATIONS = ['Wielkie Miasto', 'Zdrój nad Rzeką', 'Port Północny', 'Stara Huta', 'Jeziorna', 'Kopalnia Srebra'];
/* Rozkład na dany dzień: osobowe (zatrzymują się), towarowe (przelot),
   czasem specjalny/retro. Deterministyczny z seeda. */
function generateSchedule(day, seed, opts) {
  opts = opts || {};
  const rng = mulberry32(hashSeed('rozklad:' + seed + ':' + day));
  const weather = opts.weather || weatherForDay(day, seed);
  const trains = [];
  const baseTimes = [392, 465, 548, 631, 714, 802, 887, 964, 1051, 1136, 1219, 1298]; // 06:32 .. 21:38
  baseTimes.forEach((t, i) => {
    const dir = i % 2 === 0 ? 1 : -1;
    let delay = 0;
    const dr = rng();
    if (weather === 'storm') delay = Math.floor(rng() * 25);
    else if (weather === 'snow') delay = Math.floor(rng() * 16);
    else if (weather === 'rain' || weather === 'fog') delay = dr < 0.4 ? Math.floor(rng() * 9) : 0;
    else delay = dr < 0.18 ? Math.floor(rng() * 6) : 0;
    trains.push({
      id: 'os' + day + '-' + i, no: 'R ' + (5100 + day * 17 + i * 2), type: 'osobowy',
      time: t + Math.floor(rng() * 7) - 3, dir, track: dir > 0 ? 1 : 2, stops: true,
      from: dir > 0 ? DESTINATIONS[i % 3] : DESTINATIONS[3 + (i % 3)],
      to: dir > 0 ? DESTINATIONS[3 + (i % 3)] : DESTINATIONS[i % 3],
      delay, status: 'scheduled', announced: false
    });
  });
  const freightCount = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < freightCount; i++) {
    trains.push({
      id: 'tw' + day + '-' + i, no: 'T ' + (77000 + day * 131 + i * 977), type: 'towarowy',
      time: 420 + Math.floor(rng() * 840), dir: rng() < 0.5 ? 1 : -1, track: 2, stops: false,
      from: 'Bocznica Leśna', to: pick(rng, DESTINATIONS),
      delay: weather === 'snow' ? Math.floor(rng() * 20) : 0, status: 'scheduled', announced: false
    });
  }
  if (opts.retroDay || day % 6 === 4) {
    trains.push({
      id: 'retro' + day, no: 'RETRO ' + day, type: 'retro', time: 660, dir: 1, track: 1, stops: true,
      from: 'Muzeum Kolei', to: 'Zdrój nad Rzeką', delay: 0, status: 'scheduled', announced: false
    });
  }
  if (opts.tripDay) {
    trains.push({
      id: 'trip' + day, no: 'R 9990', type: 'specjalny', time: 575, dir: -1, track: 1, stops: true,
      from: 'Wielkie Miasto', to: 'Przystanek Leśna (wycieczka)', delay: 0, status: 'scheduled', announced: false
    });
  }
  trains.sort((a, b) => (a.time + a.delay) - (b.time + b.delay));
  return trains;
}

/* ============================ STAN FABUŁY / EKONOMIA ============================ */
const SAVE_VERSION = 1;
function createStoryState(seed) {
  return {
    version: SAVE_VERSION, seed: seed || Math.floor(Math.random() * 1e9),
    day: 1, minutes: 360, // 06:00
    money: 850, reputation: 42, cleanliness: 55,
    weather: 'clear', season: 'wiosna',
    chars: {
      piotrek: { name: 'Piotrek', energy: 90, food: 75, mood: 70, x: 1180, y: 700 },
      marcin: { name: 'Marcin', energy: 88, food: 80, mood: 78, x: 1240, y: 720 }
    },
    lucyfer: { hunger: 30, affection: 50, photos: 0 },
    inventory: { eggs: 2, coffee: 12, sandwiches: 6, soup: 4, souvenirs: 5, parts: 1, catFood: 6, firewood: 8 },
    prices: { coffee: 9, sandwiches: 14, soup: 16, souvenirs: 25, ticket: 18 },
    upgrades: { benches: 0, lighting: 0, garden: 0, bikeParking: 0, facade: 0, buffet: 0, platform: 0 },
    relationships: {}, questsDone: [], mainStage: 0,
    stats: { trainsServed: 0, passengers: 0, ticketsSold: 0, buffetEarned: 0, incidents: 0, eggsCollected: 0, photosTaken: 0, questsDone: 0 },
    flags: {}, finished: false, ending: null
  };
}
const UPGRADE_DEFS = {
  benches:     { name: 'Ławki na peronie',        costs: [220, 380, 600], desc: 'Pasażerowie czekają wygodniej (+reputacja).' },
  lighting:    { name: 'Oświetlenie peronów',     costs: [350, 550, 850], desc: 'Bezpieczniej po zmroku, ładniej nocą.' },
  garden:      { name: 'Ogród przy dworcu',       costs: [180, 320, 520], desc: 'Kwiaty, zioła do bufetu, Lucyfer ma gdzie polować.' },
  bikeParking: { name: 'Parking rowerowy',        costs: [260, 420, 650], desc: 'Mieszkańcy przyjeżdżają rowerami na pociąg.' },
  facade:      { name: 'Wygląd dworca (elewacja)',costs: [600, 950, 1400], desc: 'Odnowiona elewacja robi wrażenie na inspekcji.' },
  buffet:      { name: 'Bufet „U Marcina”',       costs: [400, 700, 1100], desc: 'Więcej stolików i lepsza kuchnia = większy utarg.' },
  platform:    { name: 'Nawierzchnia peronów',    costs: [500, 800, 1200], desc: 'Równe płyty, mniej kałuż, szybsze wsiadanie.' }
};
function upgradeCost(state, id) {
  const lvl = state.upgrades[id] || 0;
  const costs = UPGRADE_DEFS[id].costs;
  return lvl >= costs.length ? null : costs[lvl];
}
/* Sprzedaż w bufecie podczas postoju pociągu. Czysta funkcja ekonomii. */
function buffetSales(state, passengers, rng) {
  rng = rng || Math.random;
  const inv = state.inventory, pr = state.prices;
  const lvl = state.upgrades.buffet || 0;
  const attract = 0.35 + state.reputation / 220 + lvl * 0.09;
  let earned = 0; const sold = {};
  const trySell = (item, wantProb) => {
    const priceFactor = clamp(14 / Math.max(1, pr[item]), 0.35, 1.6);
    let want = Math.floor(passengers * wantProb * attract * priceFactor * (0.7 + rng() * 0.6));
    want = Math.min(want, inv[item] || 0);
    if (want > 0) { sold[item] = want; earned += want * pr[item]; }
  };
  trySell('coffee', 0.55); trySell('sandwiches', 0.4); trySell('soup', 0.22); trySell('souvenirs', 0.12);
  return { earned, sold };
}
/* Wynik inspekcji dnia 30 i jedno z 3 zakończeń. */
function inspectionScore(state) {
  const up = Object.values(state.upgrades).reduce((a, b) => a + b, 0);
  const rel = Object.values(state.relationships).reduce((a, b) => a + Math.max(0, b), 0);
  const score = Math.round(
    state.reputation * 1.6 + state.cleanliness * 0.7 + up * 9 +
    Math.min(60, state.money / 45) + Math.min(40, rel * 1.2) +
    Math.min(30, state.stats.questsDone * 3) + Math.min(20, state.lucyfer.affection / 5) -
    state.stats.incidents * 7);
  const ending = score >= 260 ? 'zlota' : score >= 165 ? 'ocalona' : 'zamknieta';
  return { score, ending };
}
function serializeState(state) { return JSON.stringify(state); }
function deserializeState(json) {
  if (!json) return null;
  try {
    const s = JSON.parse(json);
    if (!s || s.version !== SAVE_VERSION || typeof s.day !== 'number') return null;
    // Uzupełnij braki (zgodność wsteczna w obrębie wersji).
    const fresh = createStoryState(s.seed);
    for (const k in fresh) if (s[k] === undefined) s[k] = fresh[k];
    return s;
  } catch (e) { return null; }
}
function serializeLayout(layout) {
  return JSON.stringify({ app: 'przystanek-lesna-freeplay', version: SAVE_VERSION, name: layout.name || 'Układ', cells: layout.cells });
}
function deserializeLayout(json) {
  try {
    const o = typeof json === 'string' ? JSON.parse(json) : json;
    if (!o || typeof o.cells !== 'object' || o.cells === null) return null;
    const cells = {};
    for (const k in o.cells) {
      const c = o.cells[k];
      if (!c || typeof c.type !== 'string') continue;
      const p = parseKey(k);
      if (!isFinite(p.x) || !isFinite(p.y) || Math.abs(p.x) > 400 || Math.abs(p.y) > 400) continue;
      cells[k] = { type: c.type, rot: c.rot | 0, signal: !!c.signal, signalRed: !!c.signalRed,
                   roadCrossing: !!c.roadCrossing, branch: !!c.branch, name: c.name || '' };
    }
    return { name: o.name || 'Układ', cells };
  } catch (e) { return null; }
}

/* ============================ DŹWIĘK: muzyka proceduralna + SFX ============================
   Długie akustyczne utwory syntezowane WebAudio: pianino (trójkąt + zanik),
   gitara (szarpnięcie, szybki zanik + szum), skrzypce (piła + filtr + vibrato).
   Progresja 48 taktów z wariacjami ≈ 2,5–3 min pętli; inne zestawy rano /
   wieczorem / nocą / free play, z pauzami między frazami. */
const AudioEngine = {
  ctx: null, master: null, musicGain: null, sfxGain: null,
  muted: false, volume: 0.8, musicVol: 0.55, sfxVol: 0.8, voiceAnnounce: false,
  mode: 'day', playing: false, step: 0, nextTime: 0, timer: null, noiseBuf: null,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return true; }
    const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return false;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    // Lekki pogłos (splot z wygenerowaną odpowiedzią impulsową) — „poczekalnia”.
    this.verb = this.ctx.createConvolver();
    const len = Math.floor(this.ctx.sampleRate * 1.6);
    const ir = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
    this.verb.buffer = ir;
    this.verbGain = this.ctx.createGain(); this.verbGain.gain.value = 0.22;
    this.master.connect(this.ctx.destination);
    this.verb.connect(this.verbGain); this.verbGain.connect(this.master);
    this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = this.musicVol;
    this.musicGain.connect(this.master); this.musicGain.connect(this.verb);
    this.sfxGain = this.ctx.createGain(); this.sfxGain.gain.value = this.sfxVol;
    this.sfxGain.connect(this.master);
    const nb = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
    const nd = nb.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
    return true;
  },
  setMuted(m) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : this.volume; },
  applyVolumes() {
    if (!this.ctx) return;
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.musicGain.gain.value = this.musicVol;
    this.sfxGain.gain.value = this.sfxVol;
  },
  noteFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); },
  piano(midi, t, dur, vel) {
    if (!this.ctx) return;
    const f = this.noteFreq(midi);
    [[1, 1], [2, 0.35], [3, 0.12]].forEach(([mult, amp]) => {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = mult === 1 ? 'triangle' : 'sine'; o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vel * amp * 0.5, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.musicGain); o.start(t); o.stop(t + dur + 0.05);
    });
  },
  guitar(midi, t, vel) {
    if (!this.ctx) return;
    const f = this.noteFreq(midi);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(), flt = this.ctx.createBiquadFilter();
    o.type = 'sawtooth'; o.frequency.value = f;
    flt.type = 'lowpass'; flt.frequency.setValueAtTime(2600, t);
    flt.frequency.exponentialRampToValueAtTime(500, t + 0.35);
    g.gain.setValueAtTime(vel * 0.22, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    o.connect(flt); flt.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + 1);
  },
  violin(midi, t, dur, vel) {
    if (!this.ctx) return;
    const f = this.noteFreq(midi);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(), flt = this.ctx.createBiquadFilter();
    const lfo = this.ctx.createOscillator(), lfoG = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.value = f;
    lfo.frequency.value = 5.2; lfoG.gain.value = f * 0.006;
    lfo.connect(lfoG); lfoG.connect(o.frequency);
    flt.type = 'lowpass'; flt.frequency.value = 1800; flt.Q.value = 0.6;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel * 0.11, t + Math.min(0.35, dur * 0.3));
    g.gain.setValueAtTime(vel * 0.11, t + Math.max(0.35, dur - 0.3));
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(flt); flt.connect(g); g.connect(this.musicGain);
    o.start(t); lfo.start(t); o.stop(t + dur + 0.05); lfo.stop(t + dur + 0.05);
  },
  /* Progresje akordów (stopnie w tonacji) dla pór dnia. */
  PROGRESSIONS: {
    morning: { root: 62, tempo: 76, chords: [[0,4,7],[5,9,12],[7,11,14],[4,7,11],[0,4,7],[9,12,16],[5,9,12],[7,11,14]] },   // D-dur, jasno
    day:     { root: 60, tempo: 84, chords: [[0,4,7],[9,12,16],[5,9,12],[7,11,14],[0,4,7],[4,7,11],[5,9,12],[7,11,14]] },   // C-dur
    evening: { root: 57, tempo: 66, chords: [[0,3,7],[8,12,15],[3,7,10],[10,14,17],[0,3,7],[5,8,12],[8,12,15],[7,10,14]] },// a-moll ciepło
    night:   { root: 55, tempo: 54, chords: [[0,3,7],[10,14,17],[8,12,15],[3,7,10],[0,3,7],[5,8,12],[10,14,17],[7,10,14]] },// g-moll cicho
    free:    { root: 59, tempo: 92, chords: [[0,4,7],[7,11,14],[9,12,16],[5,9,12],[0,4,7],[7,11,14],[5,9,12],[7,11,14]] }   // H? -> żywiej
  },
  startMusic(mode) {
    if (!this.init()) return;
    if (mode) this.mode = mode;
    if (this.playing) return;
    this.playing = true; this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.1;
    const tick = () => {
      if (!this.playing) return;
      while (this.nextTime < this.ctx.currentTime + 0.35) this.scheduleBar();
      this.timer = setTimeout(tick, 120);
    };
    tick();
  },
  stopMusic() { this.playing = false; if (this.timer) clearTimeout(this.timer); },
  setMode(mode) { if (this.mode !== mode) { this.mode = mode; } },
  scheduleBar() {
    const P = this.PROGRESSIONS[this.mode] || this.PROGRESSIONS.day;
    const barDur = 240 / P.tempo; // 4/4
    const bar = this.step; this.step++;
    const cycle = Math.floor(bar / 8);           // wariacja co 8 taktów
    const chord = P.chords[bar % 8];
    const t = this.nextTime;
    const rng = mulberry32(hashSeed('muzyka:' + this.mode + ':' + bar));
    const rest = (bar % 16 === 15);              // pauza oddechowa co 16 taktów
    if (!rest) {
      // Pianino: bas + arpeggio (wzór zależy od wariacji)
      this.piano(P.root - 12 + chord[0], t, barDur * 0.95, 0.75);
      const pattern = cycle % 3;
      const notes = chord.concat([chord[0] + 12, chord[1] + 12]);
      for (let i = 0; i < 8; i++) {
        if (rng() < 0.14) continue;
        const idx = pattern === 0 ? i % notes.length : pattern === 1 ? (notes.length - 1 - (i % notes.length)) : (i * 2) % notes.length;
        this.piano(P.root + 12 + notes[idx], t + (barDur / 8) * i, barDur / 3, 0.34 + rng() * 0.14);
      }
      // Gitara: akordy na „i” (off-beat), ciszej nocą
      if (this.mode !== 'night' || bar % 2 === 0) {
        [1, 3, 5, 7].forEach(i => {
          chord.forEach((n, j) => this.guitar(P.root + n, t + (barDur / 8) * i + j * 0.018, this.mode === 'night' ? 0.25 : 0.5));
        });
      }
      // Skrzypce: melodia co drugi takt, frazy z pauzami
      if (bar % 2 === 0 && cycle % 4 !== 3) {
        const scale = [0, 2, 4, 7, 9, 12, 14, 16];
        let deg = 4 + Math.floor(rng() * 3);
        for (let i = 0; i < 4; i++) {
          deg = clamp(deg + Math.floor(rng() * 5) - 2, 0, scale.length - 1);
          if (rng() < 0.18) continue;
          const base = P.root + 12 + (chord[0] % 12 === 0 ? 0 : 0);
          this.violin(base + scale[deg] + (P.root % 12 === 9 || P.root % 12 === 7 ? -1 : 0), t + (barDur / 4) * i, barDur / 4 * 0.92, 0.8);
        }
      }
    }
    this.nextTime += barDur;
    if (this.step >= 48 * 4) this.step = 0; // pełna pętla wariacji ~3 min, potem od nowa
  },
  /* --- SFX --- */
  noise(dur, filterFreq, vel, type) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const flt = this.ctx.createBiquadFilter(); flt.type = type || 'bandpass'; flt.frequency.value = filterFreq; flt.Q.value = 0.9;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt); flt.connect(g); g.connect(this.sfxGain);
    src.start(t); src.stop(t + dur + 0.05);
  },
  tone(freq, dur, vel, type, slideTo) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vel, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.sfxGain); o.start(t); o.stop(t + dur + 0.05);
  },
  clack(speed01) { this.noise(0.07, 900 + speed01 * 700, 0.10 + speed01 * 0.16); setTimeout(() => this.noise(0.07, 750 + speed01 * 600, 0.08 + speed01 * 0.13), 90); },
  brakeSqueal(intensity) { this.tone(2350 + Math.random() * 500, 0.35, 0.028 * intensity, 'sine', 1900); },
  whistle(steam) {
    if (!this.ctx) return;
    const base = steam ? [622, 740, 932] : [370, 466];
    base.forEach(f => this.tone(f, steam ? 1.1 : 0.8, 0.07, 'triangle'));
    if (steam) this.noise(0.9, 3000, 0.05, 'highpass');
  },
  bell() { this.tone(1568, 0.5, 0.06, 'sine'); this.tone(2093, 0.35, 0.03, 'sine'); },
  chime() { this.tone(880, 0.4, 0.06, 'sine'); setTimeout(() => this.tone(659, 0.55, 0.06, 'sine'), 220); },
  meow() { this.tone(720, 0.32, 0.06, 'sawtooth', 980); setTimeout(() => this.tone(980, 0.25, 0.05, 'sawtooth', 620), 180); },
  cluck() { this.tone(900 + Math.random() * 300, 0.07, 0.035, 'square', 500); },
  coin() { this.tone(1320, 0.12, 0.05, 'square'); setTimeout(() => this.tone(1760, 0.2, 0.05, 'square'), 80); },
  thud() { this.noise(0.16, 160, 0.22, 'lowpass'); },
  click() { this.tone(660, 0.05, 0.04, 'triangle'); },
  announce(text) {
    this.chime();
    if (this.voiceAnnounce && typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        const u = new SpeechSynthesisUtterance(text.replace(/[🚂⚠️📣]/g, ''));
        u.lang = 'pl-PL'; u.rate = 0.96; u.volume = this.muted ? 0 : 0.9;
        window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
      } catch (e) { /* głos opcjonalny */ }
    }
  }
};

/* ============================ ASSETY (opcjonalne grafiki) ============================ */
const ASSET_NAMES = ['bg-stacja', 'bg-miasteczko', 'bg-rzeka-las', 'bg-wnetrze', 'bg-noc',
  'train-osobowy', 'train-towarowy', 'train-retro', 'piotrek', 'marcin', 'lucyfer', 'kura', 'pasazer'];
const Assets = { images: {}, loaded: 0 };
function loadAssets(onDone) {
  if (typeof Image === 'undefined') { if (onDone) onDone(); return; }
  let pending = ASSET_NAMES.length;
  const done = () => { if (--pending <= 0 && onDone) onDone(); };
  ASSET_NAMES.forEach(name => {
    const img = new Image();
    const ext = name.indexOf('bg-') === 0 ? '.jpg' : '.png';
    img.onload = () => { Assets.images[name] = img; Assets.loaded++; done(); };
    img.onerror = () => done(); // brak grafiki = fallback rysowany kodem
    img.src = 'assets/' + name + ext;
  });
}
const asset = name => Assets.images[name] || null;

/* ============================ ŚWIAT FABUŁY ============================ */
const WORLD = { w: 2600, h: 1700, track1Y: 762, track2Y: 826, sidingY: 1030, riverX: 2080 };
const ZONES = [
  { id: 'perony',    name: 'Perony i dworzec',        x: 700, y: 400, w: 1150, h: 560, bg: 'bg-stacja' },
  { id: 'wnetrze',   name: 'Wnętrze dworca',          x: 940, y: 430, w: 580, h: 260, bg: 'bg-wnetrze' },
  { id: 'miasteczko',name: 'Miasteczko Leśna',        x: 60,  y: 60,  w: 820, h: 560, bg: 'bg-miasteczko' },
  { id: 'rzeka',     name: 'Rzeka, most i las',       x: 1850,y: 60,  w: 700, h: 1050, bg: 'bg-rzeka-las' },
  { id: 'bocznica',  name: 'Bocznica i magazyn',      x: 380, y: 920, w: 1450, h: 420, bg: 'bg-stacja' },
  { id: 'wzgorze',   name: 'Wzgórze Widokowe',        x: 1850,y: 1150,w: 700, h: 500, bg: 'bg-rzeka-las' }
];
/* Budynki miasteczka i stacji: prostokąty kolizji + etykiety. Dworzec ma wnętrze. */
const BUILDINGS = [
  { id: 'sklep',     name: 'Sklep „U Hani”',      x: 170, y: 180, w: 220, h: 150, roof: '#8a4a3a', wall: '#e8dcc0', door: 'S' },
  { id: 'piekarnia', name: 'Piekarnia',           x: 470, y: 160, w: 200, h: 140, roof: '#a05a2c', wall: '#f0e2c4', door: 'S' },
  { id: 'warsztat',  name: 'Warsztat Pana Zdzisia',x: 180,y: 420, w: 240, h: 160, roof: '#4a5a66', wall: '#cfd4d0', door: 'E' },
  { id: 'pensjonat', name: 'Pensjonat „Pod Sosną”',x: 540,y: 400, w: 230, h: 170, roof: '#3e5c50', wall: '#e5ecd8', door: 'S' },
  { id: 'magazyn',   name: 'Magazyn bocznicy',    x: 1150,y: 1100,w: 300, h: 170, roof: '#5a4a3a', wall: '#b8a888', door: 'N' },
  { id: 'dom1',      name: 'Dom Pani Krystyny',   x: 1560,y: 200, w: 190, h: 140, roof: '#7a3a3a', wall: '#eee4cc', door: 'S' },
  { id: 'dom2',      name: 'Dom rodziny Nowaków', x: 1560,y: 420, w: 200, h: 140, roof: '#3a5a7a', wall: '#e2e8ee', door: 'W' }
];
const STATION = { x: 940, y: 430, w: 580, h: 260 }; // wnętrze: poczekalnia/kasa/bufet/mieszkanie
/* Ściany dworca z otworami drzwiowymi (segmenty). */
function stationWalls() {
  const s = STATION, t = 14, W = [];
  const seg = (x, y, w, h) => W.push({ x, y, w, h });
  seg(s.x, s.y, s.w, t);                                   // północ
  seg(s.x, s.y + s.h - t, 250, t); seg(s.x + 320, s.y + s.h - t, s.w - 320, t); // południe, drzwi na peron x+250..320
  seg(s.x, s.y, t, s.h); seg(s.x + s.w - t, s.y, t, s.h);  // boki
  seg(s.x + 190, s.y + 70, t, s.h - 140);                  // poczekalnia | kasa (przejścia górą/dołem)
  seg(s.x + 380, s.y + 70, t, s.h - 140);                  // kasa | bufet
  seg(s.x, s.y + 70, 460, t);                              // mieszkanie (północny pas), wejście od wschodu
  return W;
}
const TREES = (() => {
  const rng = mulberry32(4242); const arr = [];
  for (let i = 0; i < 130; i++) {
    const x = 40 + rng() * (WORLD.w - 80), y = 40 + rng() * (WORLD.h - 80);
    if (y > 660 && y < 960 && x > 500 && x < 2050) continue;          // nie na torach/peronach
    if (x > WORLD.riverX - 90 && x < WORLD.riverX + 150) continue;    // nie w rzece
    if (x > 880 && x < 1600 && y > 380 && y < 740) continue;          // nie w dworcu
    if (x < 900 && y < 640 && rng() < 0.75) continue;                 // miasteczko rzadsze
    arr.push({ x, y, r: 16 + rng() * 22, pine: rng() < 0.55, sway: rng() * TAU });
  }
  return arr;
})();
const LAMPS = [760, 980, 1200, 1420, 1640].map(x => ({ x, y: 700 })).concat([860, 1320, 1780].map(x => ({ x, y: 878 })));
const BENCH_SPOTS = [820, 1020, 1220, 1420, 1620].map(x => ({ x, y: 716 }));

/* Mieszkańcy: plany dnia (godzina -> punkt), relacje, kwestie.
   Brainrot tylko jako humor sytuacyjny — dialogi normalne, ludzkie. */
const RESIDENTS = [
  { id: 'hania', name: 'Pani Hania', role: 'sklepowa', color: '#b85c7a', home: { x: 280, y: 360 }, work: { x: 280, y: 352 },
    lines: ['Dzień dobry! Świeże mleko przyjechało porannym pociągiem. Bez tej stacji sklep by umarł.',
            'Marcin, twoje kanapki znikają szybciej, niż zdążę je policzyć. To komplement.',
            'Jak zamkną stację, to moja córka nie dojedzie na studia. Pilnujcie jej, chłopaki.'],
    quest: { title: 'Dostawa do sklepu', text: 'Pani Hania czeka na skrzynię z towarem przy magazynie. Przenieś ją do sklepu (pchnij wózek albo zanieś skrzynię).', reward: 60, rep: 3 } },
  { id: 'zdzisio', name: 'Pan Zdzisio', role: 'mechanik z warsztatu', color: '#5a6b7a', home: { x: 300, y: 620 }, work: { x: 450, y: 500 },
    lines: ['Zwrotnica przy wyjeździe znowu skrzypi. Nasmarowałem, ale zimą trzeba ją odladzać, pamiętaj.',
            'Piotrek, ty to masz łeb do techniki. Jak coś padnie, dzwoń. Albo przyjdź, telefon i tak nie działa.',
            'Kiedyś tu jeździło dwanaście pociągów dziennie. Dwanaście!'],
    quest: { title: 'Części do warsztatu', text: 'Pan Zdzisio potrzebuje części z bocznicy. Kup/zdobądź część zamienną i przynieś mu ją.', reward: 80, rep: 3 } },
  { id: 'krystyna', name: 'Pani Krystyna', role: 'emerytowana nauczycielka', color: '#7a5aa0', home: { x: 1650, y: 370 }, work: { x: 1230, y: 716 },
    lines: ['Uczyłam tu trzy pokolenia. Wszystkie wyjeżdżały z tego peronu. I wracały. To ważne, żeby wracały.',
            'Lucyfer spał dziś na rozkładzie jazdy. Wszyscy patrzyli na niego zamiast na godziny. I dobrze.',
            'Przyniosłam kwiaty do ogrodu przy dworcu. Jak będziecie podlewać, zakwitną przed inspekcją.'],
    quest: { title: 'Kwiaty dla dworca', text: 'Podlej ogród przy dworcu (interakcja przy grządkach), żeby zakwitł przed inspekcją.', reward: 40, rep: 4 } },
  { id: 'nowak', name: 'Pan Nowak', role: 'leśniczy', color: '#3e6b3a', home: { x: 1660, y: 590 }, work: { x: 1980, y: 420 },
    lines: ['W lesie przy moście widziałem dziki. A na peronie — wasze kurczaki. Leśna to dziwna stacja, ale moja.',
            'Jesienią liście na szynach to nie żart. Pociąg hamuje dwa razy dłużej. Mówię z doświadczenia.',
            'Jak będzie burza, drzewa przy torze mogą się pochylić. Daj znać, przyjadę z piłą.'],
    quest: { title: 'Drewno na zimę', text: 'Pan Nowak zostawił drewno przy lesie. Przynieś opał do mieszkania (potrzebny zimą).', reward: 50, rep: 2 } },
  { id: 'ola', name: 'Ola', role: 'studentka, dojeżdża pociągiem', color: '#c98a2e', home: { x: 650, y: 600 }, work: { x: 1100, y: 716 },
    lines: ['Pociąg o 7:45 to moje życie. Jak go zabiorą, rzucam studia. Żartuję. Prawie.',
            'Zrobiłam zdjęcie Lucyfera na rozkładzie. Ma już więcej polubień niż ja. Zasłużenie.',
            'Marcin, ta zupa w bufecie… moja babcia prosi o przepis. Babcia nigdy o nic nie prosi.'],
    quest: { title: 'Zdjęcie Lucyfera', text: 'Ola twierdzi, że zdjęcie Lucyfera śpiącego na rozkładzie robi furorę. Sfotografuj go (E przy Lucyferze), gdy śpi na rozkładzie.', reward: 45, rep: 5 } },
  { id: 'marek', name: 'Marek', role: 'piekarz', color: '#a06838', home: { x: 570, y: 330 }, work: { x: 570, y: 322 },
    lines: ['Bułki o piątej rano, pociąg o szóstej. Tak działa Leśna od czterdziestu lat.',
            'Marcin bierze ode mnie chleb do bufetu. Najlepsza reklama, jaką miałem.',
            'Jak przyjedzie retro, upiekę drożdżówki jak przed wojną. Przepis po dziadku.'],
    quest: { title: 'Chleb do bufetu', text: 'Odbierz pieczywo z piekarni i zanieś do bufetu (+kanapki).', reward: 35, rep: 2 } },
  { id: 'basia', name: 'Pani Basia', role: 'pensjonat „Pod Sosną”', color: '#4a8a8a', home: { x: 655, y: 600 }, work: { x: 655, y: 592 },
    lines: ['Goście przyjeżdżają pociągiem, wracają pociągiem i opowiadają o kocie-zawiadowcy. Lucyfer to moja najlepsza reklama.',
            'Wycieczka szkolna? Przygotuję kakao. Tylko uprzedźcie mnie dzień wcześniej, chłopaki.',
            'Cisza, las, rzeka i pociąg dwa razy dziennie. Ludzie płacą za to w mieście. Tu mają za darmo.'],
    quest: { title: 'Goście pensjonatu', text: 'Pomóż gościom pensjonatu z bagażami na peronie (pchnij wózek bagażowy do dworca).', reward: 70, rep: 3 } },
  { id: 'wiktor', name: 'Wiktor', role: 'wędkarz znad rzeki', color: '#38618a', home: { x: 1980, y: 900 }, work: { x: 2020, y: 980 },
    lines: ['Ryby biorą, kiedy przejeżdża towarowy. Wibracje. Sprawdzone przez dwadzieścia lat.',
            'Most trzyma się dobrze, ale Piotrek, obejrzyj czasem śruby. Tak z troski.',
            'Kura-podróżniczka znowu wsiadła do pociągu do Zdroju. Wróci wieczorem. Ona ma lepszy rozkład niż ja.'],
    quest: { title: 'Przegląd mostu', text: 'Sprawdź most kolejowy (interakcja na moście) i zgłoś stan Piotrkowi… znaczy: sobie. Raport dla inspekcji.', reward: 55, rep: 3 } }
];
const PASSENGER_NAMES = ['Pani z walizką', 'Student z plecakiem', 'Pan w kapeluszu', 'Babcia z koszykiem',
  'Turysta z aparatem', 'Pani z rowerem', 'Chłopak ze słuchawkami', 'Pani z psem (małym)', 'Mężczyzna z gazetą', 'Dziewczyna z książką'];
const PASSENGER_LINES = [
  'Przepraszam, czy ten pociąg na pewno jedzie do Zdroju?', 'Kawa w bufecie uratowała mi poranek.',
  'Ten kot naprawdę tu rządzi? Bo wygląda, jakby rządził.', 'Ładnie tu macie. Czysto i spokojnie.',
  'Czy zdążę na przesiadkę, jak pociąg się spóźni?', 'Zgubiłam chyba rękawiczkę na peronie…',
  'Moja babcia jeździła z tej stacji do szkoły. Musiałam zobaczyć.', 'Bilet poproszę. I jedną kanapkę. Albo dwie.'];
/* Zadania główne — etapy fabuły w 30 dni. */
const MAIN_STAGES = [
  { day: 1,  title: 'List z zarządu', text: 'Zarząd kolei: stacja do zamknięcia za 30 dni, chyba że inspekcja zobaczy żywą, zadbaną stację. Obsługuj pociągi, dbaj o pasażerów i reputację.' },
  { day: 3,  title: 'Pierwsze wrażenie', text: 'Posprzątaj perony (miotła przy dworcu), ustaw zwrotnice i semafory przed każdym pociągiem. Pasażerowie muszą czuć się zaopiekowani.' },
  { day: 6,  title: 'Bufet „U Marcina”', text: 'Rozkręć bufet: zamawiaj towar (panel B), ustaw ceny, sprzedawaj podczas postojów. Zysk = remonty.' },
  { day: 10, title: 'Miasteczko za stacją', text: 'Pomagaj mieszkańcom (zadania poboczne, J). Ich poparcie liczy się na inspekcji.' },
  { day: 14, title: 'Remonty', text: 'Zainwestuj w ławki, oświetlenie, ogród i wygląd dworca (panel B → Remonty). Inspektorzy patrzą oczami.' },
  { day: 18, title: 'Trudna pogoda', text: 'Sezon się zmienia. Deszcz, liście i śnieg wydłużają hamowanie — semafory ustawiaj wcześniej, zwrotnice odladzaj.' },
  { day: 22, title: 'Sława Lucyfera', text: 'Zdjęcia Lucyfera robią furorę. Fotografuj go (E), karm i dbaj o niego — kot-zawiadowca to twarz stacji.' },
  { day: 26, title: 'Ostatnia prosta', text: 'Domknij remonty, uzupełnij zapasy, utrzymaj czystość i reputację. Inspekcja tuż-tuż.' },
  { day: 30, title: 'DZIEŃ INSPEKCJI', text: 'Dziś przyjeżdża inspekcja. Obsłuż pociągi wzorowo, a wieczorem zapadnie decyzja o losie Przystanku Leśna.' }
];
const SIDE_QUEST_TEMPLATES = [
  { id: 'zguba', title: 'Zgubiona rzecz', text: 'Pasażer zgubił coś na peronie. Znajdź zgubę (świeci na peronie) i oddaj właścicielowi.', reward: 30, rep: 3 },
  { id: 'bagaz', title: 'Ciężki bagaż', text: 'Pchnij wózek bagażowy spod peronu do drzwi dworca.', reward: 35, rep: 2 },
  { id: 'jajka', title: 'Jajka do bufetu', text: 'Zbierz jajka z kurnika (E przy kurniku) — Marcin zrobi z nich śniadania.', reward: 25, rep: 1 },
  { id: 'sprzatanie', title: 'Czysty peron', text: 'Podnieś czystość peronów powyżej 85% (miotła).', reward: 40, rep: 3 },
  { id: 'kura', title: 'Kura na torach', text: 'Stadko kurczaków znowu na torach! Zgoń je na peron, zanim przyjedzie pociąg.', reward: 30, rep: 2 }
];
const LUCYFER_LINES = ['Miau. (To znaczy: rozkład jazdy jest mój.)', 'Mrrrp. (Inspekcja może przyjeżdżać. Jestem gotów.)',
  'Miau-miau. (Ktoś tu zapomniał o karmie. Nie wskazuję łapą.)', 'Prrr. (Dobrze rządzę tą stacją.)'];
const PIOTREK_LINES = ['Zwrotnica nasmarowana. Semafor działa. Można jechać.', 'Spokojnie. Znam tę stację na pamięć.',
  'Hamulce, przyczepność, rozkład. Wszystko się zgadza.', 'Lucyfer śpi na rozkładzie. Czyli rozkład obowiązuje.'];
const MARCIN_LINES = ['Pasażerowie najpierw! Kawa, uśmiech i dopiero potem panika.', 'Ta stacja to nasz dom. Nie oddamy jej bez walki.',
  'Zupa dnia: pomidorowa. Jak u babci, tylko moja.', 'Piotrek ogarnia technikę, ja ogarniam ludzi. I Lucyfera. Głównie Lucyfera.'];

/* ============================ STAN GRY (runtime) ============================ */
const $ = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* pełny localStorage */ } },
  raw(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  setRaw(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const G = {
  mode: 'title', canvas: null, ctx: null, W: 960, H: 540, dpr: 1,
  time: 0, lastTs: 0, fps: 60, quality: 'auto', particleScale: 1,
  keys: {}, mouse: { x: 0, y: 0, down: false, button: 0 },
  cam: { x: 1230, y: 760, zoom: 1 },
  hudVisible: true, panel: null, dialogueOpen: false, modalOpen: false, paused: false,
  settings: Object.assign({ volume: 0.8, music: 0.55, sfx: 0.8, muted: false, voice: false, quality: 'auto' },
    typeof localStorage !== 'undefined' ? LS.get('pl_settings', {}) : {}),
  // fabuła
  S: null, activeChar: 'piotrek',
  players: { piotrek: { x: 1180, y: 700, vx: 0, vy: 0, dir: 1, walk: 0 }, marcin: { x: 1240, y: 720, vx: 0, vy: 0, dir: -1, walk: 0 } },
  npcs: [], passengers: [], chickens: [], lucyfer: { x: 1230, y: 690, tx: 1230, ty: 690, state: 'sit', timer: 4, dir: 1, walk: 0 },
  schedule: [], trains: [], switches: { west: false, east: false, frozenWest: false, frozenEast: false },
  signals: { west: false, east: false }, // true = czerwony (stój)
  objects: [], particles: [], quests: [], lostItem: null, dayStats: null, eventToday: null,
  announcedIds: {}, brokenTrain: null, crossingBell: 0, trainClackTimer: 0,
  storyBg: null, storyBgKey: '',
  // free play
  free: null
};
function saveSettings() { LS.set('pl_settings', G.settings); }
function applySettings() {
  AudioEngine.volume = G.settings.volume; AudioEngine.musicVol = G.settings.music;
  AudioEngine.sfxVol = G.settings.sfx; AudioEngine.voiceAnnounce = !!G.settings.voice;
  AudioEngine.setMuted(!!G.settings.muted); AudioEngine.applyVolumes();
  G.quality = G.settings.quality || 'auto';
  const b = $('btnMute'); if (b) b.textContent = G.settings.muted ? '🔇' : '🔊';
}

/* ============================ UI: komunikaty, dialog, modal ============================ */
let toastTimer = null, announceTimer = null;
function toast(msg, ms) {
  const el = $('toast'); if (!el) return;
  el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), ms || 3600);
}
function announce(msg, voice) {
  const el = $('announcement'); if (!el) return;
  el.textContent = '📣 ' + msg; el.classList.remove('hidden');
  clearTimeout(announceTimer); announceTimer = setTimeout(() => el.classList.add('hidden'), 7000);
  AudioEngine.announce(msg);
  if (voice) toast(msg);
}
function showDialogue(name, text, choices) {
  const d = $('dialogue'); if (!d) return;
  G.dialogueOpen = true;
  $('dlgName').textContent = name;
  $('dlgText').textContent = text;
  const box = $('dlgChoices'); box.innerHTML = '';
  (choices && choices.length ? choices : [{ label: 'Zamknij (E)', fn: null }]).forEach(c => {
    const b = document.createElement('button');
    b.textContent = c.label;
    b.onclick = () => { AudioEngine.init(); AudioEngine.click(); closeDialogue(); if (c.fn) c.fn(); };
    box.appendChild(b);
  });
  d.classList.remove('hidden');
}
function closeDialogue() { const d = $('dialogue'); if (d) d.classList.add('hidden'); G.dialogueOpen = false; }
function showModal(title, bodyHtml, buttons) {
  const m = $('modal'); if (!m) return;
  G.modalOpen = true;
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  const box = $('modalButtons'); box.innerHTML = '';
  (buttons || [{ label: 'OK' }]).forEach(bd => {
    const b = document.createElement('button');
    b.textContent = bd.label;
    b.onclick = () => { AudioEngine.click(); closeModal(); if (bd.fn) bd.fn(); };
    box.appendChild(b);
  });
  m.classList.remove('hidden');
}
function closeModal() { const m = $('modal'); if (m) m.classList.add('hidden'); G.modalOpen = false; }

/* ============================ PANELE ============================ */
function openPanel(type) {
  G.panel = type;
  const p = $('panel'); if (!p) return;
  p.classList.remove('hidden');
  renderPanel();
}
function closePanel() { G.panel = null; const p = $('panel'); if (p) p.classList.add('hidden'); }
function togglePanel(type) { if (G.panel === type) closePanel(); else openPanel(type); }
const WEATHER_NAMES = { clear: '☀️ słonecznie', rain: '🌧️ deszcz', snow: '❄️ śnieg', fog: '🌫️ mgła', wind: '💨 wiatr', storm: '⛈️ burza' };
function renderPanel() {
  const title = $('panelTitle'), body = $('panelBody');
  if (!title || !body || !G.panel) return;
  const S = G.S;
  if (G.panel === 'schedule') {
    title.textContent = '🕐 Rozkład jazdy — dzień ' + (S ? S.day : 1);
    let html = '<p>Pogoda: <b>' + WEATHER_NAMES[S.weather] + '</b>, pora roku: <b>' + SEASON_NAMES[S.season] + '</b>.<br>' +
      'Przyczepność szyn μ = ' + adhesionFor(S.weather, S.season).toFixed(3) +
      ' — droga hamowania z 80 km/h ≈ <b>' + Math.round(brakingDistance(22.2, { weather: S.weather, season: S.season })) + ' m</b>.</p><table>' +
      '<tr><th>Pociąg</th><th>Godz.</th><th>Trasa</th><th>Tor</th><th>Status</th></tr>';
    G.schedule.forEach(t => {
      const st = t.status === 'done' ? 'odjechał' : t.status === 'arrived' ? 'na stacji' :
        t.status === 'approaching' ? 'nadjeżdża!' : (t.delay > 0 ? '<span class="late">+' + t.delay + ' min</span>' : 'o czasie');
      html += '<tr class="' + (t.status === 'done' ? 'done' : '') + '"><td>' + t.no + '<br><small>' + TRAIN_TYPES[t.type].name + '</small></td>' +
        '<td>' + fmtTime(t.time) + '</td><td>' + t.from + ' → ' + t.to + '</td><td>' + (t.stops ? t.track : 'przelot') + '</td><td>' + st + '</td></tr>';
    });
    body.innerHTML = html + '</table><p style="margin-top:8px">Semafory: zachodni <b>' + (G.signals.west ? '🔴 STÓJ' : '🟢 jedź') +
      '</b>, wschodni <b>' + (G.signals.east ? '🔴 STÓJ' : '🟢 jedź') + '</b>. Zwrotnice przestawisz dźwigniami przy torach (E).</p>';
  } else if (G.panel === 'quests') {
    title.textContent = '📋 Zadania';
    const stage = currentMainStage();
    let html = '<h3>Główne: ' + stage.title + '</h3><p>' + stage.text + '</p>';
    html += '<h3>Poboczne</h3>';
    if (!G.quests.length) html += '<p>Brak aktywnych zadań. Porozmawiaj z mieszkańcami (E) — ktoś zawsze czegoś potrzebuje.</p>';
    G.quests.forEach(q => {
      html += '<div class="row"><span>' + (q.done ? '✅' : '⬜') + ' <b>' + q.title + '</b><br><small>' + q.text + '</small></span>' +
        '<span>' + q.reward + ' zł</span></div>';
    });
    html += '<h3>Postęp do inspekcji</h3><p>Reputacja: <b>' + Math.round(S.reputation) + '/100</b> · Czystość: <b>' + Math.round(S.cleanliness) +
      '%</b> · Remonty: <b>' + Object.values(S.upgrades).reduce((a, b) => a + b, 0) + '/21</b> poziomów.<br>' +
      'Aktualna prognoza inspekcji: <b>' + inspectionScore(S).score + ' pkt</b> (' +
      ({ zlota: 'złota stacja 🏆', ocalona: 'stacja ocalona 🚂', zamknieta: 'grozi zamknięcie ⚠️' })[inspectionScore(S).ending] + ')</p>';
    body.innerHTML = html;
  } else if (G.panel === 'economy') {
    title.textContent = '💰 Budżet, bufet i remonty';
    const inv = S.inventory, pr = S.prices;
    let html = '<p>Budżet: <b>' + fmtMoney(S.money) + '</b> · Reputacja: <b>' + Math.round(S.reputation) + '</b></p>';
    html += '<h3>Zapasy i ceny bufetu</h3>';
    const items = [['coffee', '☕ Kawa', 10, 45], ['sandwiches', '🥪 Kanapki', 8, 55], ['soup', '🍲 Zupa', 6, 50],
                   ['souvenirs', '🧲 Pamiątki', 5, 70], ['parts', '🔧 Części zamienne', 1, 120],
                   ['catFood', '🐱 Karma Lucyfera', 5, 40], ['firewood', '🪵 Opał', 6, 35]];
    items.forEach(([id, label, pack, cost]) => {
      html += '<div class="row"><span>' + label + ': <b>' + (inv[id] || 0) + '</b>' +
        (pr[id] ? ' · cena <b>' + pr[id] + ' zł</b> <button class="panelBtn" data-price="' + id + '|-1">−</button> <button class="panelBtn" data-price="' + id + '|1">+</button>' : '') +
        '</span><button class="panelBtn" data-order="' + id + '|' + pack + '|' + cost + '" ' + (S.money < cost ? 'disabled' : '') + '>Zamów +' + pack + ' (' + cost + ' zł)</button></div>';
    });
    html += '<div class="row"><span>🥚 Jajka: <b>' + inv.eggs + '</b> <small>(z kurnika; Marcin zamienia 3 jajka w 2 kanapki — E w kuchni)</small></span></div>';
    html += '<div class="row"><span>🎟️ Cena biletu: <b>' + pr.ticket + ' zł</b></span><span>' +
      '<button class="panelBtn" data-price="ticket|-1">−</button> <button class="panelBtn" data-price="ticket|1">+</button></span></div>';
    html += '<h3>Remonty i ulepszenia</h3>';
    for (const id in UPGRADE_DEFS) {
      const def = UPGRADE_DEFS[id], lvl = S.upgrades[id] || 0, cost = upgradeCost(S, id);
      html += '<div class="row"><span><b>' + def.name + '</b> ' + '★'.repeat(lvl) + '☆'.repeat(3 - lvl) +
        '<br><small>' + def.desc + '</small></span>' +
        (cost == null ? '<span>MAX</span>' : '<button class="panelBtn" data-upgrade="' + id + '" ' + (S.money < cost ? 'disabled' : '') + '>' + cost + ' zł</button>') + '</div>';
    }
    body.innerHTML = html;
    body.querySelectorAll('[data-order]').forEach(b => b.onclick = () => {
      const [id, pack, cost] = b.getAttribute('data-order').split('|');
      if (S.money >= +cost) { S.money -= +cost; S.inventory[id] = (S.inventory[id] || 0) + +pack; AudioEngine.coin(); toast('Dostawa: +' + pack + ' (' + id + '). Pociąg towarowy dziękuje.'); renderPanel(); updateHUD(); }
    });
    body.querySelectorAll('[data-price]').forEach(b => b.onclick = () => {
      const [id, d] = b.getAttribute('data-price').split('|');
      S.prices[id] = clamp(S.prices[id] + +d, 2, 60); AudioEngine.click(); renderPanel();
    });
    body.querySelectorAll('[data-upgrade]').forEach(b => b.onclick = () => buyUpgrade(b.getAttribute('data-upgrade')));
  } else if (G.panel === 'map') {
    title.textContent = '🗺️ Mapa okolicy';
    body.innerHTML = '<canvas id="minimap" width="640" height="420"></canvas>' +
      '<p style="margin-top:6px">Strefy: perony i dworzec · wnętrze (poczekalnia/kasa/bufet/mieszkanie) · ' +
      'miasteczko (sklep/piekarnia/warsztat/pensjonat) · rzeka, most i las · bocznica i magazyn · wzgórze widokowe.</p>';
    drawMinimap($('minimap'));
  } else if (G.panel === 'help') {
    title.textContent = '❓ Pomoc i sterowanie';
    body.innerHTML = HELP_HTML;
  } else if (G.panel === 'settings') {
    title.textContent = '⚙️ Ustawienia';
    body.innerHTML =
      '<div class="row"><span>Głośność ogólna</span><input type="range" id="setVol" min="0" max="100" value="' + Math.round(G.settings.volume * 100) + '"></div>' +
      '<div class="row"><span>Muzyka</span><input type="range" id="setMusic" min="0" max="100" value="' + Math.round(G.settings.music * 100) + '"></div>' +
      '<div class="row"><span>Efekty (pociągi, dzwonki)</span><input type="range" id="setSfx" min="0" max="100" value="' + Math.round(G.settings.sfx * 100) + '"></div>' +
      '<div class="row"><span>Wyciszenie (N)</span><button class="panelBtn" id="setMute">' + (G.settings.muted ? '🔇 wyciszone' : '🔊 gra') + '</button></div>' +
      '<div class="row"><span>Głos zapowiedzi (syntezator)</span><button class="panelBtn" id="setVoice">' + (G.settings.voice ? 'włączony' : 'wyłączony') + '</button></div>' +
      '<div class="row"><span>Jakość / cząsteczki</span><select id="setQuality">' +
      ['auto', 'wysoka', 'niska'].map(q => '<option ' + (G.settings.quality === q ? 'selected' : '') + '>' + q + '</option>').join('') + '</select></div>' +
      '<p style="margin-top:8px"><small>Muzyka jest generowana na żywo (pianino, gitara, skrzypce) — inna rano, wieczorem i nocą, ' +
      'pętle ok. 3 minut z wariacjami i pauzami. Zapis fabuły i Free Play trzymane są osobno w tej przeglądarce.</small></p>';
    const bind = (id, key) => { const el = $(id); if (el) el.oninput = () => { G.settings[key] = el.value / 100; applySettings(); saveSettings(); }; };
    bind('setVol', 'volume'); bind('setMusic', 'music'); bind('setSfx', 'sfx');
    $('setMute').onclick = () => { G.settings.muted = !G.settings.muted; applySettings(); saveSettings(); renderPanel(); };
    $('setVoice').onclick = () => { G.settings.voice = !G.settings.voice; applySettings(); saveSettings(); renderPanel(); if (G.settings.voice) announce('Zapowiedzi głosowe włączone.'); };
    $('setQuality').onchange = e => { G.settings.quality = e.target.value; applySettings(); saveSettings(); };
  }
}
const HELP_HTML =
  '<h3>Fabuła</h3><p>' +
  '<span class="kbd">W A S D</span>/<span class="kbd">←↑↓→</span> ruch · <span class="kbd">Shift</span> bieg<br>' +
  '<span class="kbd">E</span> interakcja (rozmowa, dźwignia, semafor, kasa, bufet, łóżko…)<br>' +
  '<span class="kbd">Q</span> przełącz Piotrek ⇄ Marcin (drugi idzie za tobą, ale nie w kupie)<br>' +
  '<span class="kbd">T</span> rozkład · <span class="kbd">J</span> zadania · <span class="kbd">B</span> budżet/bufet/remonty<br>' +
  '<span class="kbd">M</span> mapa · <span class="kbd">H</span> pomoc · <span class="kbd">F9</span> ukryj HUD · <span class="kbd">N</span> wycisz<br>' +
  '<span class="kbd">Esc</span> zamknij panel / menu</p>' +
  '<h3>Jak ratować stację</h3><p>Przed pociągiem ustaw zwrotnicę na właściwy tor i semafor na zielone. ' +
  'Zgoń kurczaki z torów. Sprzedawaj bilety (kasa) i jedzenie (bufet Marcina) podczas postoju. ' +
  'Sprzątaj, remontuj, pomagaj mieszkańcom, fotografuj Lucyfera. Śpij w mieszkaniu, jedz w kuchni — ' +
  'zmęczony Piotrek i głodny Marcin to gorsza obsługa. Dzień 30 = inspekcja i jedno z trzech zakończeń.</p>' +
  '<h3>Free Play (edytor)</h3><p>Wybierz narzędzie i maluj po siatce (przeciąganie). <span class="kbd">R</span> obraca element. ' +
  'Semafor/przejazd stawiasz na torze. Pociągi puszczasz przyciskami; hamują przed czerwonym semaforem i na przystankach. ' +
  '<span class="kbd">C</span> kamera za pociągiem, <span class="kbd">V</span> tryb maszynisty: <span class="kbd">W</span>/<span class="kbd">S</span> ' +
  'nastawnik/hamulec, <span class="kbd">Spacja</span> gwizd. Kółko myszy = zoom, prawy przycisk = przesuwanie mapy. Bez limitów pieniężnych.</p>';
function drawMinimap(cv) {
  if (!cv) return;
  const c = cv.getContext('2d'), sx = cv.width / WORLD.w, sy = cv.height / WORLD.h;
  c.fillStyle = '#2c4634'; c.fillRect(0, 0, cv.width, cv.height);
  c.fillStyle = '#3a6b8a'; c.fillRect(WORLD.riverX * sx, 0, 130 * sx, cv.height);
  c.strokeStyle = '#d8d2c0'; c.lineWidth = 3;
  [WORLD.track1Y, WORLD.track2Y].forEach(y => { c.beginPath(); c.moveTo(0, y * sy); c.lineTo(cv.width, y * sy); c.stroke(); });
  c.lineWidth = 2; c.beginPath(); c.moveTo(500 * sx, WORLD.sidingY * sy); c.lineTo(1750 * sx, WORLD.sidingY * sy); c.stroke();
  c.fillStyle = '#e8dcc0';
  BUILDINGS.concat([STATION]).forEach(b => c.fillRect(b.x * sx, b.y * sy, b.w * sx, b.h * sy));
  c.font = '11px sans-serif'; c.fillStyle = '#fff';
  ZONES.forEach(z => c.fillText(z.name, (z.x + 10) * sx, (z.y + 22) * sy));
  const p = G.players[G.activeChar];
  c.fillStyle = '#ffd98a'; c.beginPath(); c.arc(p.x * sx, p.y * sy, 6, 0, TAU); c.fill();
  c.fillStyle = '#111'; c.beginPath(); c.arc(G.lucyfer.x * sx, G.lucyfer.y * sy, 4, 0, TAU); c.fill();
  c.strokeStyle = '#ffd98a'; c.lineWidth = 2; c.stroke();
}
function buyUpgrade(id) {
  const S = G.S, cost = upgradeCost(S, id);
  if (cost == null || S.money < cost) { toast('Za mało środków w budżecie stacji.'); return; }
  S.money -= cost; S.upgrades[id]++;
  S.reputation = clamp(S.reputation + 2, 0, 100);
  AudioEngine.coin();
  toast('🔨 ' + UPGRADE_DEFS[id].name + ' — poziom ' + S.upgrades[id] + '. Mieszkańcy zauważą.');
  G.storyBgKey = ''; // przerysuj tło z nowym elementem
  renderPanel(); updateHUD(); saveStory(false);
}
function currentMainStage() {
  const day = G.S ? G.S.day : 1;
  let stage = MAIN_STAGES[0];
  MAIN_STAGES.forEach(s => { if (day >= s.day) stage = s; });
  return stage;
}

/* ============================ FABUŁA: start, dzień, zapis ============================ */
const TIME_SCALE = 2; // 1 sekunda gry = 2 minuty świata (dzień ~8 min)
const PX_PER_M = 6;   // skala świata dla fizyki pociągów
function startStory(newGame) {
  AudioEngine.init();
  if (newGame || !G.S) {
    G.S = createStoryState();
    G.S.weather = weatherForDay(1, G.S.seed);
    G.S.season = seasonForDay(1);
  }
  G.mode = 'story';
  $('titleScreen').classList.add('hidden');
  $('freeBar').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('objective').classList.remove('hidden');
  closePanel(); closeDialogue(); closeModal();
  setupDay(G.S.day, true);
  G.players.piotrek.x = G.S.chars.piotrek.x; G.players.piotrek.y = G.S.chars.piotrek.y;
  G.players.marcin.x = G.S.chars.marcin.x; G.players.marcin.y = G.S.chars.marcin.y;
  G.cam.x = G.players[G.activeChar].x; G.cam.y = G.players[G.activeChar].y; G.cam.zoom = 1;
  AudioEngine.startMusic(musicModeForTime());
  updateHUD(); updateObjective();
  if (newGame) {
    showDialogue('Marcin', 'Piotrek, przyszedł list z zarządu. Zamykają Leśną za 30 dni, jeśli inspekcja nie zobaczy żywej stacji. ' +
      'Ty ogarniasz technikę, ja ludzi i bufet, a Lucyfer… Lucyfer już śpi na rozkładzie. Czyli rządzi.', [
      { label: 'Piotrek: „Spokojnie. Znam skrót.”', fn: () => toast('Cel: przetrwać 30 dni i przejść inspekcję. Rozkład: T, zadania: J, budżet: B.') },
      { label: 'Marcin: „Najpierw kawa. Potem ratujemy świat.”', fn: () => { G.S.chars.marcin.mood = clamp(G.S.chars.marcin.mood + 5, 0, 100); } }
    ]);
  }
}
function musicModeForTime() {
  if (G.mode === 'free') return 'free';
  const m = G.S ? G.S.minutes : 600;
  if (m < 540) return 'morning';
  if (m < 1020) return 'day';
  if (m < 1260) return 'evening';
  return 'night';
}
function saveStory(notify) {
  if (!G.S) return;
  G.S.chars.piotrek.x = Math.round(G.players.piotrek.x); G.S.chars.piotrek.y = Math.round(G.players.piotrek.y);
  G.S.chars.marcin.x = Math.round(G.players.marcin.x); G.S.chars.marcin.y = Math.round(G.players.marcin.y);
  LS.setRaw('pl_story_save', serializeState(G.S));
  if (notify) toast('💾 Zapisano fabułę (dzień ' + G.S.day + ').');
}
function loadStorySave() { return deserializeState(LS.raw('pl_story_save')); }
function setupDay(day, first) {
  const S = G.S;
  S.day = day; S.season = seasonForDay(day);
  S.weather = day === 1 && first ? S.weather : weatherForDay(day, S.seed);
  if (!first) S.minutes = 360;
  // Wydarzenia dnia
  const rng = mulberry32(hashSeed('event:' + S.seed + ':' + day));
  G.eventToday = null;
  if (S.weather === 'storm') G.eventToday = 'burza';
  else if (day === 12 || day === 24) G.eventToday = 'wycieczka';
  else if (day % 6 === 4) G.eventToday = 'retro';
  else if (day >= 5 && rng() < 0.22) G.eventToday = 'awaria';
  else if (S.season === 'zima' && rng() < 0.6) G.eventToday = 'oblodzenie';
  G.schedule = generateSchedule(day, S.seed, { weather: S.weather, tripDay: G.eventToday === 'wycieczka', retroDay: G.eventToday === 'retro' });
  if (day === 30) {
    G.schedule.push({ id: 'inspekcja', no: 'INSPEKCJA', type: 'specjalny', time: 660, dir: 1, track: 1, stops: true,
      from: 'Zarząd Kolei', to: 'Przystanek Leśna', delay: 0, status: 'scheduled', announced: false, inspection: true });
    G.schedule.sort((a, b) => a.time - b.time);
  }
  G.trains = []; G.passengers = []; G.announcedIds = {}; G.brokenTrain = null; G.lostItem = null;
  G.dayStats = { income: 0, costs: 0, trains: 0, passengers: 0, repStart: S.reputation };
  G.switches.frozenWest = G.switches.frozenEast = (S.season === 'zima' && (S.weather === 'snow' || G.eventToday === 'oblodzenie'));
  // Mieszkańcy
  G.npcs = RESIDENTS.map(r => ({ def: r, x: r.home.x, y: r.home.y, tx: r.home.x, ty: r.home.y, dir: 1, walk: 0, talkCd: 0 }));
  // Kurczaki: stadko + kura-podróżniczka
  G.chickens = [];
  const crng = mulberry32(hashSeed('kury:' + S.seed + ':' + day));
  for (let i = 0; i < 7; i++) G.chickens.push({ x: 780 + crng() * 90, y: 600 + crng() * 50, vx: 0, vy: 0, dir: 1, walk: crng() * 9, traveler: false, onTrain: false });
  G.chickens.push({ x: 1100, y: 716, vx: 0, vy: 0, dir: 1, walk: 0, traveler: true, onTrain: false });
  // Lucyfer
  G.lucyfer = { x: 1230, y: 692, tx: 1230, ty: 692, state: 'sleepBoard', timer: 26, dir: 1, walk: 0, photoCd: 0 };
  // Obiekty fizyczne: wózki bagażowe, skrzynie, beczki (pęd + kolizje)
  G.objects = [
    { kind: 'cart', x: 1010, y: 880, vx: 0, vy: 0, r: 20, label: 'wózek bagażowy' },
    { kind: 'cart', x: 1480, y: 716, vx: 0, vy: 0, r: 20, label: 'wózek bagażowy' },
    { kind: 'crate', x: 1280, y: 1060, vx: 0, vy: 0, r: 17, label: 'skrzynia' },
    { kind: 'crate', x: 1325, y: 1065, vx: 0, vy: 0, r: 17, label: 'skrzynia' },
    { kind: 'barrel', x: 1180, y: 1075, vx: 0, vy: 0, r: 15, label: 'beczka' },
    { kind: 'barrel', x: 470, y: 620, vx: 0, vy: 0, r: 15, label: 'beczka' }
  ];
  G.storyBgKey = '';
  if (!first) {
    const evText = { burza: '⛈️ Dziś burza — spodziewaj się opóźnień.', wycieczka: '🧒 Dziś wycieczka szkolna! Będzie głośno i wesoło.',
      retro: '🚂 Dziś przyjeżdża pociąg retro. Pani Basia już piecze drożdżówki.', awaria: '🔧 Coś dziś może się zepsuć. Miej części pod ręką.',
      oblodzenie: '🧊 Zwrotnice oblodzone! Odladzaj je przy dźwigniach (E), zanim przyjedzie pociąg.' }[G.eventToday];
    announce('Dzień ' + day + '/30 · ' + SEASON_NAMES[S.season] + ' · ' + WEATHER_NAMES[S.weather] + (evText ? ' ' + evText : ''));
  }
  updateObjective();
}
function updateObjective() {
  const el = $('objective'); if (!el || !G.S) return;
  const stage = currentMainStage();
  const next = G.schedule.find(t => t.status === 'scheduled' || t.status === 'approaching');
  el.innerHTML = '<b>Dzień ' + G.S.day + '/30 — ' + stage.title + '</b><br>' +
    (next ? 'Następny: ' + TRAIN_TYPES[next.type].name + ' ' + next.no + ' o ' + fmtTime(next.time + next.delay) +
      (next.stops ? ' (tor ' + next.track + ')' : ' (przelot)') : 'Dziś już bez pociągów. Można spać.');
}
function endDay(slept) {
  const S = G.S;
  if (S.day >= 30) { finale(); return; }
  const upkeep = 90 + Object.values(S.upgrades).reduce((a, b) => a + b, 0) * 6;
  S.money -= upkeep; G.dayStats.costs += upkeep;
  // Reputacja dryfuje ku czystości i obsłudze
  S.reputation = clamp(S.reputation + (S.cleanliness - 55) * 0.03, 0, 100);
  S.cleanliness = clamp(S.cleanliness - 7, 5, 100);
  ['piotrek', 'marcin'].forEach(id => {
    const c = S.chars[id];
    c.energy = clamp(c.energy + (slept ? 62 : 38), 5, 100);
    c.food = clamp(c.food - 18, 5, 100);
    c.mood = clamp(c.mood + (S.reputation > 55 ? 4 : -2), 0, 100);
  });
  S.lucyfer.hunger = clamp(S.lucyfer.hunger + 22, 0, 100);
  const summary = '<table>' +
    '<tr><td>Pociągi obsłużone</td><td>' + G.dayStats.trains + '</td></tr>' +
    '<tr><td>Pasażerowie</td><td>' + G.dayStats.passengers + '</td></tr>' +
    '<tr><td>Przychody dnia</td><td>+' + fmtMoney(G.dayStats.income) + '</td></tr>' +
    '<tr><td>Koszty utrzymania</td><td>−' + fmtMoney(upkeep) + '</td></tr>' +
    '<tr><td>Budżet</td><td>' + fmtMoney(S.money) + '</td></tr>' +
    '<tr><td>Reputacja</td><td>' + Math.round(S.reputation) + '/100</td></tr></table>' +
    '<p>' + (S.day === 29 ? 'Jutro inspekcja. Lucyfer już ćwiczy minę zawiadowcy.' :
      'Do inspekcji zostało <b>' + (30 - S.day) + '</b> dni.') + '</p>';
  const nextDay = S.day + 1;
  showModal('🌙 Koniec dnia ' + S.day, summary, [{
    label: 'Zacznij dzień ' + nextDay, fn: () => {
      setupDay(nextDay, false);
      G.players.piotrek.x = 1060; G.players.piotrek.y = 520;
      G.players.marcin.x = 1120; G.players.marcin.y = 540;
      saveStory(false); updateHUD();
    }
  }]);
  saveStory(false);
}
function finale() {
  const S = G.S;
  const { score, ending } = inspectionScore(S);
  S.finished = true; S.ending = ending;
  const texts = {
    zlota: ['🏆 Złota Stacja', 'Inspektorzy wysiedli, zobaczyli czyste perony, pachnący bufet, mieszkańców z transparentem ' +
      '„LEŚNA ŻYJE” i Lucyfera śpiącego dokładnie na rozkładzie jazdy. Jeden z nich zrobił mu zdjęcie. ' +
      'Przystanek Leśna nie tylko zostaje — dostaje tytuł Stacji Roku i dodatkowe połączenia. ' +
      'Piotrek: „Mówiłem. Znam skrót.” Marcin płacze ze szczęścia. Lucyfer: „Miau.” (Zasłużenie.)'],
    ocalona: ['🚂 Stacja ocalona', 'Inspekcja była długa i drobiazgowa, ale Leśna obroniła się: pociągi jeżdżą, ludzie wracają, ' +
      'bufet pachnie zupą. Stacja zostaje na kolejne lata. Wieczorem miasteczko urządza piknik na peronie, ' +
      'a kura-podróżniczka wraca ostatnim pociągiem, jakby nigdy nic.'],
    zamknieta: ['🌧️ Ostatni pociąg', 'Inspektorzy byli uprzejmi, ale liczby nie kłamią: za mało pasażerów, za dużo zaniedbań. ' +
      'Za miesiąc rozkład zniknie z tablicy. Piotrek i Marcin żegnają ostatni pociąg z peronu, trzymając się za ręce. ' +
      'Lucyfer zostaje. Koty zawsze zostają. A Leśna… Leśna jeszcze wróci. Może w nowej grze.']
  };
  const t = texts[ending];
  showModal(t[0] + ' — finał', '<p>' + t[1] + '</p><table>' +
    '<tr><td>Wynik inspekcji</td><td>' + score + ' pkt</td></tr>' +
    '<tr><td>Pociągi obsłużone</td><td>' + S.stats.trainsServed + '</td></tr>' +
    '<tr><td>Pasażerowie</td><td>' + S.stats.passengers + '</td></tr>' +
    '<tr><td>Zdjęcia Lucyfera</td><td>' + S.stats.photosTaken + '</td></tr>' +
    '<tr><td>Zadania wykonane</td><td>' + S.stats.questsDone + '</td></tr></table>',
    [{ label: 'Graj dalej (free roam)', fn: () => { S.day = 30; S.minutes = 720; setupDay(30, false); S.minutes = 720; } },
     { label: 'Menu główne', fn: () => toTitle() },
     { label: 'Nowa gra', fn: () => startStory(true) }]);
  saveStory(false);
}
function toTitle() {
  G.mode = 'title';
  saveStory(false);
  if (G.free) saveFreeAutosave();
  $('titleScreen').classList.remove('hidden');
  $('hud').classList.add('hidden'); $('objective').classList.add('hidden');
  $('freeBar').classList.add('hidden');
  closePanel(); closeDialogue();
  refreshTitle();
  AudioEngine.setMode('evening'); AudioEngine.startMusic('evening');
}
function refreshTitle() {
  const save = loadStorySave();
  const btn = $('btnContinue'), info = $('titleSaveInfo');
  if (save && !save.finished) {
    btn.disabled = false;
    btn.textContent = '▶ Kontynuuj — dzień ' + save.day + '/30';
    info.textContent = 'Zapis fabuły: dzień ' + save.day + ', reputacja ' + Math.round(save.reputation) + ', budżet ' + fmtMoney(save.money) + '.';
  } else if (save && save.finished) {
    btn.disabled = false; btn.textContent = '▶ Kontynuuj — po finale (dzień 30)';
    info.textContent = 'Ukończono fabułę. Możesz dograć stację albo zacząć od nowa.';
  } else {
    btn.disabled = true; btn.textContent = '▶ Kontynuuj (brak zapisu)';
    info.textContent = 'Brak zapisu fabuły — zacznij nową grę.';
  }
}

/* ============================ FABUŁA: aktualizacja świata ============================ */
function colliders() {
  const rects = BUILDINGS.map(b => ({ x: b.x, y: b.y, w: b.w, h: b.h })).concat(stationWalls());
  return rects;
}
let _colliders = null;
function moveWithCollision(ent, dx, dy, r) {
  if (!_colliders) _colliders = colliders();
  const hit = (x, y) => {
    if (x < 30 || y < 30 || x > WORLD.w - 30 || y > WORLD.h - 30) return true;
    // rzeka: przejście tylko mostem kolejowym (y~730-860) i kładką (y~1030-1100)
    if (x > WORLD.riverX && x < WORLD.riverX + 130 && !((y > 715 && y < 875) || (y > 1015 && y < 1115))) return true;
    for (const rc of _colliders) {
      if (x + r > rc.x && x - r < rc.x + rc.w && y + r > rc.y && y - r < rc.y + rc.h) return true;
    }
    return false;
  };
  if (!hit(ent.x + dx, ent.y)) ent.x += dx; else ent.vx = 0;
  if (!hit(ent.x, ent.y + dy)) ent.y += dy; else ent.vy = 0;
}
function updateStory(dt) {
  const S = G.S;
  if (!G.dialogueOpen && !G.modalOpen) S.minutes += dt * TIME_SCALE;
  if (S.minutes >= 1410) { S.minutes = 1410; if (!G.modalOpen) { toast('🌙 Późno już. Lucyfer zamyka stację.'); endDay(false); } }
  AudioEngine.setMode(musicModeForTime());
  updatePlayers(dt);
  updateNPCs(dt);
  updateLucyfer(dt);
  updateChickens(dt);
  updateScheduleAndTrains(dt);
  updatePassengers(dt);
  updateObjects(dt);
  updateNeeds(dt);
  checkQuestConditions();
  spawnWeatherParticles(dt);
  // Kamera za aktywną postacią
  const p = G.players[G.activeChar];
  G.cam.x = lerp(G.cam.x, p.x, 1 - Math.pow(0.001, dt));
  G.cam.y = lerp(G.cam.y, p.y, 1 - Math.pow(0.001, dt));
  G.hudTimer = (G.hudTimer || 0) - dt;
  if (G.hudTimer <= 0) { G.hudTimer = 0.25; updateHUD(); updateObjective(); updatePrompt(); }
}
function updatePlayers(dt) {
  const S = G.S;
  const me = G.players[G.activeChar];
  const otherId = G.activeChar === 'piotrek' ? 'marcin' : 'piotrek';
  const other = G.players[otherId];
  let mx = 0, my = 0;
  if (!G.dialogueOpen && !G.modalOpen && !G.panel) {
    if (G.keys['a'] || G.keys['arrowleft']) mx -= 1;
    if (G.keys['d'] || G.keys['arrowright']) mx += 1;
    if (G.keys['w'] || G.keys['arrowup']) my -= 1;
    if (G.keys['s'] || G.keys['arrowdown']) my += 1;
    if (G.touchMove) { mx = G.touchMove.x; my = G.touchMove.y; }
  }
  const len = Math.hypot(mx, my) || 1;
  const tired = S.chars[G.activeChar].energy < 18 ? 0.62 : 1;
  const speed = ((G.keys['shift']) ? 285 : 195) * tired;
  me.vx = (mx / len) * speed * (mx || my ? 1 : 0);
  me.vy = (my / len) * speed * (mx || my ? 1 : 0);
  moveWithCollision(me, me.vx * dt, me.vy * dt, 13);
  if (mx) me.dir = mx > 0 ? 1 : -1;
  me.walk += Math.hypot(me.vx, me.vy) * dt * 0.045;
  // Towarzysz: idzie obok/z tyłu z własnym przesunięciem — NIE w kupie krok w krok.
  const side = otherId === 'marcin' ? 1 : -1;
  const tx = me.x - me.dir * 46 + side * 26, ty = me.y + 30 + Math.sin(G.time * 0.7 + side) * 8;
  const d = dist(other.x, other.y, tx, ty);
  if (d > 720) { other.x = tx; other.y = ty; }
  else if (d > 14) {
    const sp = clamp(d * 2.2, 60, 300);
    const vx = (tx - other.x) / d * sp, vy = (ty - other.y) / d * sp;
    moveWithCollision(other, vx * dt, vy * dt, 13);
    other.dir = vx >= 0 ? 1 : -1;
    other.walk += sp * dt * 0.045;
  }
  // Pchanie obiektów fizycznych
  G.objects.forEach(o => {
    const dd = dist(me.x, me.y, o.x, o.y);
    if (dd < o.r + 15 && dd > 0.01) {
      const push = (o.kind === 'cart' ? 190 : 130);
      o.vx += ((o.x - me.x) / dd) * push * dt * 3.2 + me.vx * dt * 1.4;
      o.vy += ((o.y - me.y) / dd) * push * dt * 3.2 + me.vy * dt * 1.4;
    }
  });
}
function npcTarget(r, minutes) {
  if (minutes < 430 || minutes > 1230) return r.home;
  if (r.id === 'ola' && minutes < 560) return { x: 1100, y: 716 };
  if (r.id === 'krystyna' && minutes > 600 && minutes < 900) return { x: 1230, y: 716 };
  if (minutes > 1020 && minutes < 1140) return { x: 1150 + (hashSeed(r.id) % 260), y: 716 }; // wieczorny spacer na peron
  return r.work;
}
function updateNPCs(dt) {
  G.npcs.forEach(n => {
    n.talkCd = Math.max(0, n.talkCd - dt);
    const t = npcTarget(n.def, G.S.minutes);
    const d = dist(n.x, n.y, t.x, t.y);
    if (d > 18) {
      const sp = 58;
      moveWithCollision(n, (t.x - n.x) / d * sp * dt, (t.y - n.y) / d * sp * dt, 12);
      n.dir = t.x >= n.x ? 1 : -1; n.walk += dt * 4.2;
    }
  });
}
const LUCYFER_SPOTS = [
  { x: 1230, y: 692, state: 'sleepBoard', label: 'śpi na rozkładzie jazdy' },
  { x: 1400, y: 600, state: 'sit', label: 'nadzoruje bufet' },
  { x: 1050, y: 716, state: 'sit', label: 'patrzy na tory jak zawiadowca' },
  { x: 860, y: 540, state: 'sit', label: 'poluje w ogrodzie (na motyle)' },
  { x: 1080, y: 505, state: 'sleep', label: 'śpi w mieszkaniu' },
  { x: 1500, y: 880, state: 'sit', label: 'kontroluje peron 2' }
];
function updateLucyfer(dt) {
  const L = G.lucyfer, S = G.S;
  L.photoCd = Math.max(0, L.photoCd - dt);
  L.timer -= dt;
  const spot = LUCYFER_SPOTS.find(s => s.state === L.state && Math.abs(s.x - L.tx) < 2);
  if (L.timer <= 0) {
    const next = pick(Math.random, LUCYFER_SPOTS);
    L.tx = next.x; L.ty = next.y; L.state = 'walk'; L.pendingState = next.state;
    L.timer = 14 + Math.random() * 22;
    if (S.lucyfer.hunger > 75) { L.tx = 1400; L.ty = 600; L.pendingState = 'sit'; }
  }
  const d = dist(L.x, L.y, L.tx, L.ty);
  if (d > 8) {
    const sp = 95;
    moveWithCollision(L, (L.tx - L.x) / d * sp * dt, (L.ty - L.y) / d * sp * dt, 9);
    L.dir = L.tx >= L.x ? 1 : -1; L.walk += dt * 7;
    if (L.state !== 'walk') L.state = 'walk';
  } else if (L.state === 'walk') {
    L.state = L.pendingState || 'sit';
  }
  L.spotLabel = spot ? spot.label : (L.state === 'sleepBoard' ? 'śpi na rozkładzie jazdy' : '');
}
function updateChickens(dt) {
  const p = G.players[G.activeChar];
  const trainNear = G.trains.find(t => t.state === 'approach' && Math.abs(t.x - 1230) < 1500);
  G.chickens.forEach((c, i) => {
    if (c.onTrain) return;
    // Stadko trzyma się razem, ale rozbiega się przed graczem i pociągiem (zganianie).
    let ax = 0, ay = 0;
    const dp = dist(c.x, c.y, p.x, p.y);
    if (dp < 95) { ax += (c.x - p.x) / (dp + 1) * 260; ay += (c.y - p.y) / (dp + 1) * 260; if (Math.random() < dt * 0.7) AudioEngine.cluck(); }
    if (trainNear && Math.abs(c.y - trainNear.laneY) < 60 && Math.abs(c.x - trainNear.x) < 620) {
      ay += (c.y < trainNear.laneY ? -1 : 1) * 420; ax += (c.x < trainNear.x ? -1 : 1) * 120;
    }
    // Przyciąganie do kurnika / peronu, gdy daleko
    const home = c.traveler ? { x: 1100, y: 716 } : { x: 815, y: 625 };
    const dh = dist(c.x, c.y, home.x, home.y);
    if (dh > 240) { ax += (home.x - c.x) / dh * 60; ay += (home.y - c.y) / dh * 60; }
    // Losowe dziobanie i occasionalne wejście na tory (humor sytuacyjny, zadanie)
    if (Math.random() < dt * 0.25) { c.vx += (Math.random() - 0.5) * 90; c.vy += (Math.random() - 0.5) * 90; }
    if (!c.traveler && trainNear && Math.random() < dt * 0.012 && Math.abs(c.y - trainNear.laneY) > 90) {
      c.vy += (trainNear.laneY - c.y) * 1.6; // jedna kura zawsze musi sprawdzić tory
      addSideQuest('kura');
    }
    c.vx = (c.vx + ax * dt) * Math.pow(0.12, dt);
    c.vy = (c.vy + ay * dt) * Math.pow(0.12, dt);
    const sp = Math.hypot(c.vx, c.vy);
    if (sp > 175) { c.vx *= 175 / sp; c.vy *= 175 / sp; }
    moveWithCollision(c, c.vx * dt, c.vy * dt, 8);
    if (Math.abs(c.vx) > 4) c.dir = c.vx > 0 ? 1 : -1;
    c.walk += sp * dt * 0.09;
  });
}
function updateObjects(dt) {
  G.objects.forEach(o => {
    o.x += o.vx * dt; o.y += o.vy * dt;
    const fr = Math.pow(o.kind === 'cart' ? 0.35 : 0.08, dt); // wózek toczy się dłużej
    o.vx *= fr; o.vy *= fr;
    if (Math.abs(o.vx) < 1.5) o.vx = 0;
    if (Math.abs(o.vy) < 1.5) o.vy = 0;
    // Kolizje ze ścianami (odbicie z utratą energii)
    if (!_colliders) _colliders = colliders();
    for (const rc of _colliders) {
      const nx = clamp(o.x, rc.x, rc.x + rc.w), ny = clamp(o.y, rc.y, rc.y + rc.h);
      const d = dist(o.x, o.y, nx, ny);
      if (d < o.r && d > 0.01) {
        const pushx = (o.x - nx) / d, pushy = (o.y - ny) / d;
        o.x = nx + pushx * o.r; o.y = ny + pushy * o.r;
        const vn = o.vx * pushx + o.vy * pushy;
        if (vn < 0) { o.vx -= 1.55 * vn * pushx; o.vy -= 1.55 * vn * pushy; if (Math.abs(vn) > 45) AudioEngine.thud(); }
      }
    }
    o.x = clamp(o.x, 40, WORLD.w - 40); o.y = clamp(o.y, 40, WORLD.h - 40);
  });
  // Kolizje obiekt-obiekt (sprężyste, z pędem)
  for (let i = 0; i < G.objects.length; i++) for (let j = i + 1; j < G.objects.length; j++) {
    const a = G.objects[i], b = G.objects[j];
    const d = dist(a.x, a.y, b.x, b.y), min = a.r + b.r;
    if (d < min && d > 0.01) {
      const nx = (b.x - a.x) / d, ny = (b.y - a.y) / d, overlap = (min - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy, vn = rvx * nx + rvy * ny;
      if (vn < 0) { a.vx += vn * nx * 0.8; a.vy += vn * ny * 0.8; b.vx -= vn * nx * 0.8; b.vy -= vn * ny * 0.8; AudioEngine.thud(); }
    }
  }
}
function updateNeeds(dt) {
  const S = G.S, hours = dt * TIME_SCALE / 60;
  ['piotrek', 'marcin'].forEach(id => {
    const c = S.chars[id];
    c.energy = clamp(c.energy - hours * 4.6, 0, 100);
    c.food = clamp(c.food - hours * 5.4, 0, 100);
    const target = 55 + (S.reputation - 50) * 0.3 + (c.food > 45 ? 8 : -10) + (c.energy > 45 ? 6 : -12);
    c.mood = clamp(c.mood + (target - c.mood) * hours * 0.35, 0, 100);
  });
  S.lucyfer.hunger = clamp(S.lucyfer.hunger + hours * 3.4, 0, 100);
  S.cleanliness = clamp(S.cleanliness - hours * 1.15, 4, 100);
  if (S.chars[G.activeChar].energy < 15 && Math.random() < dt * 0.02) toast('🥱 ' + S.chars[G.activeChar].name + ' ledwo stoi. Łóżko w mieszkaniu albo kawa z bufetu.');
  if (S.chars[G.activeChar].food < 15 && Math.random() < dt * 0.02) toast('🍲 ' + S.chars[G.activeChar].name + ' jest głodny. Kuchnia w mieszkaniu albo bufet.');
  if (S.lucyfer.hunger > 85 && Math.random() < dt * 0.015) toast('🐱 Lucyfer patrzy na miskę. Potem na ciebie. Potem znowu na miskę.');
}
function spawnWeatherParticles(dt) {
  const w = G.S.weather;
  if (w !== 'rain' && w !== 'storm' && w !== 'snow' && w !== 'wind') return;
  const rate = (w === 'storm' ? 130 : w === 'snow' ? 55 : 80) * G.particleScale;
  G.particleAcc = (G.particleAcc || 0) + rate * dt;
  while (G.particleAcc > 1) {
    G.particleAcc -= 1;
    if (G.particles.length > 420) break;
    G.particles.push({
      kind: w === 'snow' ? 'snow' : w === 'wind' ? 'leaf' : 'rain',
      x: G.cam.x + (Math.random() - 0.5) * G.W * 1.25, y: G.cam.y - G.H * 0.62,
      vx: w === 'wind' ? 190 : (Math.random() - 0.5) * 40 - 25,
      vy: w === 'snow' ? 55 + Math.random() * 45 : w === 'wind' ? 26 : 560 + Math.random() * 160,
      life: 2.4, size: 1.6 + Math.random() * 2.4, phase: Math.random() * TAU
    });
  }
}
function updateParticles(dt) {
  for (let i = G.particles.length - 1; i >= 0; i--) {
    const p = G.particles[i];
    p.life -= dt;
    p.x += (p.vx + (p.kind === 'snow' ? Math.sin(G.time * 2 + p.phase) * 22 : 0)) * dt;
    p.y += p.vy * dt;
    if (p.life <= 0 || p.y > G.cam.y + G.H * 0.75) G.particles.splice(i, 1);
  }
}

/* ============================ FABUŁA: pociągi i pasażerowie ============================ */
function updateScheduleAndTrains(dt) {
  const S = G.S;
  G.schedule.forEach(t => {
    const eta = t.time + t.delay;
    if (t.status === 'scheduled' && S.minutes >= eta - 18 && !t.announced) {
      t.announced = true;
      announce('Pociąg ' + TRAIN_TYPES[t.type].name.toLowerCase() + ' ' + t.no + ' z ' + t.from + ' do ' + t.to +
        (t.stops ? ' wjedzie na tor ' + t.track + ' o ' + fmtTime(eta) : ' przejedzie bez zatrzymania ok. ' + fmtTime(eta)) +
        (t.delay ? '. Opóźnienie ' + t.delay + ' min.' : '.'));
      if (t.stops) spawnWaitingPassengers(t);
    }
    if (t.status === 'scheduled' && S.minutes >= eta - 16) spawnStoryTrain(t);
  });
  for (let i = G.trains.length - 1; i >= 0; i--) {
    if (updateStoryTrain(G.trains[i], dt)) G.trains.splice(i, 1);
  }
  // Dzwonek przejazdu
  const nearCrossing = G.trains.some(t => Math.abs(t.x - 620) < 620 && t.speed > 1);
  if (nearCrossing) {
    G.crossingBell -= dt;
    if (G.crossingBell <= 0) { G.crossingBell = 0.85; AudioEngine.bell(); }
  }
}
function spawnWaitingPassengers(t) {
  const S = G.S;
  const rng = mulberry32(hashSeed('pas:' + S.seed + ':' + t.id));
  let count = Math.round(3 + S.reputation / 11 + rng() * 5);
  if (S.weather === 'storm' || S.weather === 'snow') count = Math.max(2, count - 3);
  if (t.type === 'retro') count += 7;
  if (t.type === 'specjalny') count += 12;
  const platformY = t.track === 1 ? 716 : 878;
  for (let i = 0; i < count; i++) {
    const fromTown = rng() < 0.7;
    G.passengers.push({
      name: pick(rng, PASSENGER_NAMES), color: pick(rng, ['#b85c7a', '#38618a', '#3e6b3a', '#c98a2e', '#7a5aa0', '#4a8a8a', '#a03a3a']),
      x: fromTown ? 700 + rng() * 200 : 1230 + (rng() - 0.5) * 300, y: fromTown ? 640 : platformY,
      tx: 950 + rng() * 560, ty: platformY + (rng() - 0.5) * 16,
      state: 'wait', trainId: t.id, dir: 1, walk: rng() * 9,
      request: rng() < 0.16 ? pick(rng, ['ticket', 'lost', 'help']) : null, served: false
    });
  }
  if (G.passengers.some(p => p.request === 'lost' && p.trainId === t.id) && !G.lostItem) {
    G.lostItem = { x: 900 + rng() * 650, y: platformY, label: pick(rng, ['rękawiczka', 'parasol', 'książka', 'szalik']) };
    addSideQuest('zguba');
  }
}
function spawnStoryTrain(t) {
  t.status = 'approaching';
  const spec = TRAIN_TYPES[t.type];
  const dir = t.dir;
  G.trains.push({
    sched: t, type: t.type, dir, x: dir > 0 ? -650 : WORLD.w + 650,
    laneY: dir > 0 ? WORLD.track1Y : WORLD.track2Y,
    speed: Math.min(spec.vmax, 21), throttle: 0, brake: 0,
    wagons: spec.wagons, mass: spec.mass, power: spec.power, vmax: spec.vmax,
    state: 'approach', dwell: 0, served: false, wrongTrackWarned: false, chickenWarned: false,
    broken: false, repairSteps: 0, sway: Math.random() * TAU, clackAcc: 0, whistleDone: false
  });
}
function trainStopTarget(tr) {
  // Zwraca {x, reason} najbliższego punktu zatrzymania albo null (droga wolna).
  const dir = tr.dir, t = tr.sched;
  const candidates = [];
  if (tr.state === 'approach' && t.stops) candidates.push({ x: 1230, reason: 'station' });
  if (tr.state === 'approach' || tr.state === 'depart') {
    if (dir > 0 && G.signals.west && tr.x < 880) candidates.push({ x: 880, reason: 'signal' });
    if (dir < 0 && G.signals.east && tr.x > 1580) candidates.push({ x: 1580, reason: 'signal' });
  }
  const ahead = candidates.filter(c => (c.x - tr.x) * dir > -4);
  if (!ahead.length) return null;
  ahead.sort((a, b) => Math.abs(a.x - tr.x) - Math.abs(b.x - tr.x));
  return ahead[0];
}
function updateStoryTrain(tr, dtReal) {
  // Fizyka prawdziwa, ale czas pociągu przyspieszony względem skali świata,
  // żeby dojazd z hamowaniem trwał ~15 s gry, a nie pół minuty.
  const dt = tr.state === 'dwell' ? dtReal : dtReal * 2.4;
  const S = G.S, t = tr.sched, dir = tr.dir;
  const opts = { weather: S.weather, season: S.season };
  // Zwrotnica decyduje o torze wjazdu
  if (tr.state === 'approach') {
    if (dir > 0 && tr.x > 700 && tr.x < 900) tr.laneY = lerp(tr.laneY, G.switches.west ? WORLD.track2Y : WORLD.track1Y, dt * 2.4);
    if (dir < 0 && tr.x < 1800 && tr.x > 1600) tr.laneY = lerp(tr.laneY, G.switches.east ? WORLD.track1Y : WORLD.track2Y, dt * 2.4);
    if (!tr.whistleDone && Math.abs(tr.x - 1230) < 1500) { tr.whistleDone = true; AudioEngine.whistle(tr.type === 'retro'); }
  }
  // Kurczaki na torach -> hamowanie nagłe
  const chickenOnTrack = G.chickens.some(c => !c.onTrain && Math.abs(c.y - tr.laneY) < 30 && Math.abs(c.x - tr.x) < 700 && (c.x - tr.x) * dir > 0);
  let throttle = 0, brake = 0;
  if (tr.state === 'dwell') {
    tr.dwell -= dt; brake = 1;
    if (tr.dwell <= 0 && !tr.broken) departTrain(tr);
  } else {
    const target = trainStopTarget(tr);
    const spec = TRAIN_TYPES[tr.type];
    let desired = spec.vmax;
    if (!t.stops && Math.abs(tr.x - 1230) < 900) desired = Math.min(desired, 13.5); // przelot przez stację
    if (target) {
      const distM = Math.abs(target.x - tr.x) / PX_PER_M;
      const bd = brakingDistance(tr.speed, opts);
      if (distM < bd * 1.3 + 25) brake = Math.max(brake, brakeLevelForStop(tr.speed, distM, opts));
      else if (tr.speed < desired) throttle = 0.75;
      if (distM < 1.2 && tr.speed < 0.4) {
        tr.speed = 0;
        if (target.reason === 'station' && tr.state === 'approach') arriveTrain(tr);
        else if (target.reason === 'signal' && !tr.signalToast) {
          tr.signalToast = true;
          toast('🔴 Pociąg ' + t.no + ' stoi przed semaforem. Przestaw go na zielone (E przy semaforze)!');
        }
      }
      if (target.reason !== 'signal') tr.signalToast = false;
    } else {
      tr.signalToast = false;
      if (tr.speed < desired) throttle = tr.state === 'depart' ? 1 : 0.8;
    }
    if (chickenOnTrack && tr.speed > 3.5) {
      const nearest = Math.min.apply(null, G.chickens.filter(c => Math.abs(c.y - tr.laneY) < 30).map(c => Math.abs(c.x - tr.x)));
      if (nearest / PX_PER_M < brakingDistance(tr.speed, opts) * 1.15 + 20) {
        brake = 1; throttle = 0;
        if (!tr.chickenWarned) {
          tr.chickenWarned = true;
          announce('Uwaga! Kurczaki na torach! Maszynista hamuje nagle!');
          S.stats.incidents++; G.dayStats.incidents = (G.dayStats.incidents || 0) + 1;
          S.reputation = clamp(S.reputation - 2, 0, 100);
        }
      }
    }
  }
  tr.throttle = throttle; tr.brake = brake;
  const res = trainPhysicsStep(tr, dt, opts);
  tr.x += dir * res.moved * PX_PER_M;
  tr.sway += dt * (2 + tr.speed * 0.55);
  // Stukot kół zależny od prędkości + pisk hamulców + para retro
  const p = G.players[G.activeChar];
  const audible = clamp(1 - dist(p.x, p.y, tr.x, tr.laneY) / 1150, 0, 1);
  if (tr.speed > 1.5 && audible > 0.03) {
    tr.clackAcc += res.moved;
    if (tr.clackAcc > 12.5) { tr.clackAcc = 0; AudioEngine.clack(clamp(tr.speed / 25, 0, 1) * audible); }
    if (brake > 0.45 && tr.speed > 4 && Math.random() < dt * 2.2) AudioEngine.brakeSqueal(brake * audible);
  }
  if (tr.type === 'retro' && tr.speed > 0.5 && Math.random() < dt * (4 + tr.throttle * 14) * G.particleScale && G.particles.length < 420) {
    G.particles.push({ kind: 'steam', x: tr.x + dir * 120, y: tr.laneY - 58, vx: -dir * 26, vy: -58 - Math.random() * 30, life: 1.7, size: 9 + Math.random() * 10, phase: 0 });
  }
  // Koniec trasy
  if ((dir > 0 && tr.x > WORLD.w + 800) || (dir < 0 && tr.x < -800)) {
    t.status = 'done';
    return true;
  }
  return false;
}
function arriveTrain(tr) {
  const S = G.S, t = tr.sched;
  tr.state = 'dwell'; tr.speed = 0;
  t.status = 'arrived';
  const actualTrack = Math.abs(tr.laneY - WORLD.track1Y) < Math.abs(tr.laneY - WORLD.track2Y) ? 1 : 2;
  let repDelta = 1;
  if (actualTrack !== t.track) {
    repDelta = -3; S.stats.incidents++;
    announce('Pociąg ' + t.no + ' wjechał na tor ' + actualTrack + ' zamiast ' + t.track + '! Zwrotnica była źle ustawiona. Pasażerowie biegną przez kładkę.');
    G.passengers.forEach(p => { if (p.trainId === t.id && p.state === 'wait') p.ty = actualTrack === 1 ? 716 : 878; });
  } else {
    announce('Pociąg ' + t.no + ' do ' + t.to + ' wjechał na tor ' + actualTrack + '. Postój ok. 6 minut. Bufet zaprasza!');
  }
  if (t.delay >= 12) repDelta -= 1;
  S.reputation = clamp(S.reputation + repDelta, 0, 100);
  // Awaria dnia: pierwszy popołudniowy pociąg osobowy
  if (G.eventToday === 'awaria' && !G.brokenTrain && t.type === 'osobowy' && S.minutes > 600) {
    tr.broken = true; G.brokenTrain = tr; tr.repairSteps = S.inventory.parts > 0 ? 3 : 6;
    announce('🔧 Awaria lokomotywy pociągu ' + t.no + '! Piotrek, do roboty — napraw przy lokomotywie (E), najlepiej z częścią zamienną.');
  }
  tr.dwell = t.type === 'retro' ? 26 : t.type === 'specjalny' ? 24 : 17;
  // Wysiadający
  const rng = mulberry32(hashSeed('wys:' + S.seed + ':' + t.id));
  let alighting = Math.round(2 + rng() * 6 + S.reputation / 18);
  if (t.type === 'specjalny') alighting += 14;
  if (t.inspection) alighting = 3;
  const platformY = actualTrack === 1 ? 716 : 878;
  for (let i = 0; i < alighting; i++) {
    G.passengers.push({
      name: t.inspection ? 'Inspektor' : pick(rng, PASSENGER_NAMES),
      color: t.inspection ? '#2c2c34' : pick(rng, ['#b85c7a', '#38618a', '#3e6b3a', '#c98a2e', '#7a5aa0']),
      x: 1030 + rng() * 400, y: platformY, tx: 700 + rng() * 500, ty: 600 + rng() * 80,
      state: 'alight', trainId: t.id, dir: -1, walk: rng() * 9, request: null, served: true
    });
  }
  // Kura-podróżniczka wsiada (czasem) — wróci wieczornym
  const hen = G.chickens.find(c => c.traveler);
  if (hen && !hen.onTrain && t.type === 'osobowy' && S.minutes < 900 && Math.random() < 0.55) {
    hen.onTrain = true;
    toast('🐔 Kura-podróżniczka wsiadła do pociągu do ' + t.to + '. Wróci wieczorem. Ona ma bilet miesięczny. Chyba.');
  } else if (hen && hen.onTrain && S.minutes > 1020) {
    hen.onTrain = false; hen.x = 1100; hen.y = platformY;
    toast('🐔 Kura-podróżniczka wróciła. Wygląda na zadowoloną z wycieczki.');
  }
  // Ekonomia postoju: bilety + bufet
  const boarding = G.passengers.filter(p => p.trainId === t.id && p.state === 'wait');
  boarding.forEach(p => { p.state = 'board'; p.tx = 1030 + Math.random() * 400; p.ty = platformY; });
  const ticketIncome = Math.round(boarding.length * S.prices.ticket * 0.92);
  const marcinNear = dist(G.players.marcin.x, G.players.marcin.y, 1400, 600) < 420 || Math.abs(G.players.marcin.y - platformY) < 90;
  const sales = buffetSales(S, boarding.length + alighting, rng);
  const buffetIncome = Math.round(sales.earned * (marcinNear ? 1 : 0.45));
  for (const item in sales.sold) S.inventory[item] -= sales.sold[item];
  S.money += ticketIncome + buffetIncome;
  S.stats.ticketsSold += boarding.length;
  S.stats.buffetEarned += buffetIncome;
  S.stats.passengers += boarding.length + alighting;
  G.dayStats.income += ticketIncome + buffetIncome;
  G.dayStats.passengers += boarding.length + alighting;
  if (ticketIncome + buffetIncome > 0) {
    AudioEngine.coin();
    toast('🎟️ Bilety +' + ticketIncome + ' zł · 🍲 bufet +' + buffetIncome + ' zł' + (marcinNear ? ' (Marcin w formie!)' : ' (Marcin daleko — sprzedaż słabsza)'));
  }
  if (S.cleanliness > 80) S.reputation = clamp(S.reputation + 1, 0, 100);
  updateHUD();
}
function departTrain(tr) {
  const t = tr.sched;
  tr.state = 'depart';
  t.status = 'departed';
  G.S.stats.trainsServed++; G.dayStats.trains++;
  G.passengers = G.passengers.filter(p => !(p.trainId === t.id && (p.state === 'board' || p.state === 'wait')));
  announce('Pociąg ' + t.no + ' odjeżdża do ' + t.to + '. Dziękujemy za podróż z Przystanku Leśna!');
  AudioEngine.whistle(tr.type === 'retro');
  if (t.inspection) setTimeout(() => { if (G.mode === 'story' && !G.modalOpen) finale(); }, 9000);
  saveStory(false);
}
function updatePassengers(dt) {
  for (let i = G.passengers.length - 1; i >= 0; i--) {
    const p = G.passengers[i];
    const d = dist(p.x, p.y, p.tx, p.ty);
    if (d > 10) {
      const sp = p.state === 'board' ? 92 : 66;
      moveWithCollision(p, (p.tx - p.x) / d * sp * dt, (p.ty - p.y) / d * sp * dt, 11);
      p.dir = p.tx >= p.x ? 1 : -1; p.walk += dt * 5;
    } else if (p.state === 'alight') {
      p.state = 'leave'; p.tx = 240 + Math.random() * 420; p.ty = 330 + Math.random() * 260;
    } else if (p.state === 'leave' && d <= 12) {
      G.passengers.splice(i, 1);
    }
  }
}

/* ============================ FABUŁA: zadania ============================ */
function addSideQuest(templateId, fromResident) {
  if (G.quests.some(q => q.id === templateId && !q.done)) return;
  const tpl = SIDE_QUEST_TEMPLATES.find(q => q.id === templateId);
  if (!tpl) return;
  G.quests.push({ id: tpl.id, title: tpl.title, text: tpl.text, reward: tpl.reward, rep: tpl.rep, done: false, from: fromResident || null });
  toast('📋 Nowe zadanie: ' + tpl.title);
}
function addResidentQuest(resident) {
  const q = resident.quest;
  if (!q || G.quests.some(x => x.id === 'res-' + resident.id && !x.done)) return false;
  if (G.S.questsDone.indexOf('res-' + resident.id + '-' + G.S.day) >= 0) return false;
  G.quests.push({ id: 'res-' + resident.id, title: q.title, text: q.text, reward: q.reward, rep: q.rep, done: false, from: resident.id });
  toast('📋 Zadanie: ' + q.title);
  return true;
}
function completeQuest(q) {
  if (q.done) return;
  q.done = true;
  G.S.money += q.reward;
  G.S.reputation = clamp(G.S.reputation + (q.rep || 0), 0, 100);
  G.S.stats.questsDone++;
  if (q.from) G.S.relationships[q.from] = (G.S.relationships[q.from] || 0) + 2;
  G.S.questsDone.push(q.id + '-' + G.S.day);
  AudioEngine.coin();
  toast('✅ Zadanie wykonane: ' + q.title + ' (+' + q.reward + ' zł, reputacja +' + (q.rep || 0) + ')');
  G.quests = G.quests.filter(x => x !== q);
  updateHUD(); saveStory(false);
}
function checkQuestConditions() {
  G.quests.slice().forEach(q => {
    if (q.id === 'sprzatanie' && G.S.cleanliness >= 85) completeQuest(q);
    if (q.id === 'kura' && !G.chickens.some(c => !c.onTrain && (Math.abs(c.y - WORLD.track1Y) < 34 || Math.abs(c.y - WORLD.track2Y) < 34))) completeQuest(q);
    if (q.id === 'bagaz' || q.id === 'res-basia') {
      const cart = G.objects.find(o => o.kind === 'cart');
      if (cart && dist(cart.x, cart.y, 1230, 700) < 90) completeQuest(q);
    }
    if (q.id === 'res-krystyna' && G.S.flags.gardenWateredDay === G.S.day) completeQuest(q);
    if (q.id === 'res-ola' && G.S.flags.lucyferPhotoDay === G.S.day) completeQuest(q);
    if (q.id === 'res-marek' && G.S.flags.breadDay === G.S.day) completeQuest(q);
    if (q.id === 'res-nowak' && G.S.flags.firewoodDay === G.S.day) completeQuest(q);
    if (q.id === 'res-wiktor' && G.S.flags.bridgeDay === G.S.day) completeQuest(q);
    if (q.id === 'res-hania' && G.objects.some(o => o.kind === 'crate' && dist(o.x, o.y, 280, 360) < 130)) completeQuest(q);
    if (q.id === 'res-zdzisio' && G.S.flags.partsDeliveredDay === G.S.day) completeQuest(q);
  });
}

/* ============================ FABUŁA: interakcje (E) ============================ */
function nearestInteraction() {
  const p = G.players[G.activeChar], S = G.S;
  const list = [];
  const add = (x, y, r, label, fn) => { const d = dist(p.x, p.y, x, y); if (d < r) list.push({ d, label, fn }); };
  // Ludzie i kot
  G.npcs.forEach(n => add(n.x, n.y, 62, 'Porozmawiaj: ' + n.def.name, () => talkResident(n)));
  G.passengers.forEach(ps => add(ps.x, ps.y, 58, 'Pasażer: ' + ps.name + (ps.request && !ps.served ? ' (ma prośbę!)' : ''), () => talkPassenger(ps)));
  add(G.lucyfer.x, G.lucyfer.y, 64, 'Lucyfer ' + (G.lucyfer.spotLabel || '') + ' — pogłaskaj / nakarm / zdjęcie', () => interactLucyfer());
  const otherId = G.activeChar === 'piotrek' ? 'marcin' : 'piotrek';
  add(G.players[otherId].x, G.players[otherId].y, 58, 'Porozmawiaj: ' + S.chars[otherId].name, () => {
    showDialogue(S.chars[otherId].name, pick(Math.random, otherId === 'piotrek' ? PIOTREK_LINES : MARCIN_LINES));
    S.chars.piotrek.mood = clamp(S.chars.piotrek.mood + 2, 0, 100);
    S.chars.marcin.mood = clamp(S.chars.marcin.mood + 2, 0, 100);
  });
  // Urządzenia stacyjne
  add(740, 700, 70, 'Dźwignia zwrotnicy zachodniej (tor ' + (G.switches.west ? '2' : '1') + ')' + (G.switches.frozenWest ? ' — OBLODZONA!' : ''), () => toggleSwitch('west'));
  add(1740, 700, 70, 'Dźwignia zwrotnicy wschodniej (tor ' + (G.switches.east ? '1' : '2') + ')' + (G.switches.frozenEast ? ' — OBLODZONA!' : ''), () => toggleSwitch('east'));
  add(880, 722, 66, 'Semafor zachodni: ' + (G.signals.west ? '🔴 STÓJ' : '🟢 jedź') + ' — przestaw', () => toggleSignal('west'));
  add(1580, 722, 66, 'Semafor wschodni: ' + (G.signals.east ? '🔴 STÓJ' : '🟢 jedź') + ' — przestaw', () => toggleSignal('east'));
  add(1230, 692, 76, 'Tablica z rozkładem jazdy', () => openPanel('schedule'));
  add(965, 706, 62, 'Miotła — posprzątaj perony', () => {
    S.cleanliness = clamp(S.cleanliness + 16, 0, 100);
    S.chars[G.activeChar].energy = clamp(S.chars[G.activeChar].energy - 3, 0, 100);
    AudioEngine.noise(0.3, 2400, 0.05, 'highpass');
    toast('🧹 Perony lśnią. Czystość: ' + Math.round(S.cleanliness) + '%. Lucyfer aprobuje z daleka.');
    if (Math.random() < 0.3) addSideQuest('sprzatanie');
    updateHUD();
  });
  // Wnętrze dworca
  add(1235, 565, 86, 'Kasa biletowa — obsłuż pasażerów / budżet', () => {
    const waiting = G.passengers.filter(x => x.state === 'wait' && x.request === 'ticket' && !x.served);
    if (waiting.length) {
      waiting.forEach(x => x.served = true);
      const earn = waiting.length * S.prices.ticket;
      S.money += earn; G.dayStats.income += earn; S.reputation = clamp(S.reputation + 1, 0, 100);
      AudioEngine.coin(); toast('🎟️ Sprzedano bilety: +' + earn + ' zł. Miłej podróży!');
    } else openPanel('economy');
    updateHUD();
  });
  add(1400, 590, 92, 'Bufet „U Marcina” — gotuj / jedz / ceny', () => interactBuffet());
  add(1085, 492, 80, 'Kuchnia mieszkania — zjedz posiłek', () => eatMeal());
  add(995, 492, 78, 'Łóżko — śpij (koniec dnia)', () => {
    showModal('🌙 Sen', '<p>Zakończyć dzień ' + S.day + ' i obudzić się o 6:00? Lucyfer przejmie nocną zmianę. (Śpiąc na rozkładzie.)</p>',
      [{ label: 'Śpij', fn: () => endDay(true) }, { label: 'Jeszcze nie' }]);
  });
  // Miasteczko
  add(280, 352, 84, 'Sklep „U Hani” — zakupy', () => openPanel('economy'));
  add(570, 322, 84, 'Piekarnia Marka — odbierz pieczywo', () => {
    if (S.flags.breadDay === S.day) { toast('Marek: „Dziś już brałeś. Jutro świeże.”'); return; }
    S.flags.breadDay = S.day; S.inventory.sandwiches += 6;
    toast('🥖 Świeże pieczywo do bufetu: +6 kanapek. Pachnie na cały peron.');
    updateHUD();
  });
  add(450, 500, 90, 'Warsztat Pana Zdzisia — części i naprawy', () => {
    if (G.quests.some(q => q.id === 'res-zdzisio') && S.inventory.parts > 0) {
      S.inventory.parts--; S.flags.partsDeliveredDay = S.day;
      toast('🔧 Część dostarczona. Pan Zdzisio: „Złoty chłopak.”');
    } else if (S.money >= 120) {
      showDialogue('Pan Zdzisio', 'Część zamienna do lokomotywy? Mam jedną. 120 zł i jest twoja. Zimą i przy awariach jak znalazł.', [
        { label: 'Kup część (120 zł)', fn: () => { S.money -= 120; S.inventory.parts++; AudioEngine.coin(); updateHUD(); } },
        { label: 'Może później' }]);
    } else toast('Pan Zdzisio: „Część kosztuje 120 zł. Wróć, jak bufet zarobi.”');
  });
  add(655, 592, 88, 'Pensjonat „Pod Sosną”', () => {
    showDialogue('Pani Basia', 'Goście pytają o Lucyfera częściej niż o śniadanie. Jakbyście mieli zdjęcie kota na rozkładzie, powieszę w holu.');
    addSideQuest('bagaz', 'basia');
  });
  add(1300, 1085, 96, 'Magazyn bocznicy — skrzynie i części', () => {
    if (S.flags.magazynDay === S.day) { toast('Magazyn przeszukany. Zostały tylko beczki i wspomnienia.'); return; }
    S.flags.magazynDay = S.day;
    if (Math.random() < 0.6) { S.inventory.parts++; toast('🔧 Znalazłeś część zamienną w magazynie!'); }
    else { S.inventory.souvenirs += 3; toast('🧲 Znalazłeś karton pamiątek: +3 do bufetu.'); }
    updateHUD();
  });
  // Przyroda i kurczaki
  add(800, 590, 86, 'Kurnik — zbierz jajka', () => {
    const eggs = 2 + Math.floor(Math.random() * 4) + (S.upgrades.garden > 0 ? 1 : 0);
    S.inventory.eggs += eggs; S.stats.eggsCollected += eggs;
    AudioEngine.cluck(); toast('🥚 Zebrano jajka: +' + eggs + ' (razem ' + S.inventory.eggs + '). Marcin już planuje śniadania.');
    addSideQuest('jajka');
    const q = G.quests.find(x => x.id === 'jajka'); if (q) completeQuest(q);
    updateHUD();
  });
  add(862, 520, 92, 'Ogród przy dworcu — podlej', () => {
    S.flags.gardenWateredDay = S.day;
    S.reputation = clamp(S.reputation + 1, 0, 100);
    G.storyBgKey = '';
    toast('🌻 Ogród podlany. Kwiaty Pani Krystyny zakwitną przed inspekcją.');
    updateHUD();
  });
  add(2145, 795, 110, 'Most kolejowy — przegląd techniczny', () => {
    S.flags.bridgeDay = S.day;
    showDialogue('Piotrek (przegląd mostu)', 'Śruby dokręcone, przęsła bez pęknięć, rzeka płynie jak trzeba. Raport dla inspekcji gotowy. Wiktor miał rację, żeby sprawdzić.');
  });
  add(2290, 1380, 110, 'Wzgórze Widokowe — oddech i widok', () => {
    S.chars[G.activeChar].mood = clamp(S.chars[G.activeChar].mood + 9, 0, 100);
    toast('🌄 Cała Leśna jak na dłoni: stacja, rzeka, las. Warto o to walczyć.');
  });
  add(1985, 1010, 90, 'Brzeg rzeki — drewno Pana Nowaka', () => {
    if (S.flags.firewoodDay === S.day) { toast('Drewno już zabrane. Rzeka szumi dalej.'); return; }
    S.flags.firewoodDay = S.day; S.inventory.firewood += 6;
    toast('🪵 Zabrano opał: +6. Zimą w mieszkaniu będzie ciepło.');
  });
  BENCH_SPOTS.forEach(b => add(b.x, b.y, 46, 'Ławka — usiądź na chwilę', () => {
    const c = S.chars[G.activeChar];
    c.energy = clamp(c.energy + 6, 0, 100); c.mood = clamp(c.mood + 4, 0, 100);
    toast('🪑 Chwila oddechu na peronie. Pociągi poczekają. (Nie poczekają, ale miło tak myśleć.)');
  }));
  if (G.lostItem) add(G.lostItem.x, G.lostItem.y, 56, 'Zguba: ' + G.lostItem.label + ' — podnieś', () => {
    const owner = G.passengers.find(x => x.request === 'lost' && !x.served);
    G.lostItem = null;
    if (owner) { owner.served = true; S.reputation = clamp(S.reputation + 2, 0, 100); toast('🧣 Oddano zgubę właścicielowi. „Dziękuję! Ta stacja ma serce.”'); }
    else toast('🧣 Zguba trafiła do biura rzeczy znalezionych (szuflada w kasie).');
    const q = G.quests.find(x => x.id === 'zguba'); if (q) completeQuest(q);
    updateHUD();
  });
  if (G.brokenTrain && G.brokenTrain.broken) {
    const tr = G.brokenTrain;
    add(tr.x + tr.dir * 120, tr.laneY, 150, '🔧 Napraw lokomotywę (' + tr.repairSteps + ' kroków)', () => repairTrain(tr));
  }
  list.sort((a, b) => a.d - b.d);
  return list[0] || null;
}
function toggleSwitch(which) {
  const frozenKey = which === 'west' ? 'frozenWest' : 'frozenEast';
  if (G.switches[frozenKey]) {
    if (G.activeChar === 'piotrek' || Math.random() < 0.6) {
      G.switches[frozenKey] = false;
      AudioEngine.noise(0.4, 3200, 0.08, 'highpass');
      toast('🧊 Zwrotnica ' + (which === 'west' ? 'zachodnia' : 'wschodnia') + ' odladzona! Teraz przestaw ją jeszcze raz.');
    } else toast('🧊 Lód trzyma mocno. Piotrek zrobiłby to szybciej (Q). Spróbuj jeszcze raz.');
    return;
  }
  G.switches[which] = !G.switches[which];
  AudioEngine.thud(); setTimeout(() => AudioEngine.click(), 140);
  const track = which === 'west' ? (G.switches.west ? 2 : 1) : (G.switches.east ? 1 : 2);
  toast('🔀 Zwrotnica ' + (which === 'west' ? 'zachodnia' : 'wschodnia') + ' → tor ' + track + '.');
}
function toggleSignal(which) {
  G.signals[which] = !G.signals[which];
  AudioEngine.click();
  toast((G.signals[which] ? '🔴 Semafor ' : '🟢 Semafor ') + (which === 'west' ? 'zachodni' : 'wschodni') +
    (G.signals[which] ? ': STÓJ. Pociąg zahamuje przed stacją.' : ': droga wolna.'));
}
function repairTrain(tr) {
  const S = G.S;
  tr.repairSteps--;
  AudioEngine.noise(0.25, 1400, 0.09);
  if (tr.repairSteps > 0) { toast('🔧 Naprawa… jeszcze ' + tr.repairSteps + ' kroków. ' + (S.inventory.parts > 0 ? '' : '(Z częścią byłoby szybciej.)')); return; }
  if (S.inventory.parts > 0) S.inventory.parts--;
  tr.broken = false; G.brokenTrain = null;
  tr.dwell = Math.max(tr.dwell, 6);
  S.reputation = clamp(S.reputation + 4, 0, 100);
  announce('Lokomotywa naprawiona! Pociąg ' + tr.sched.no + ' ruszy za chwilę. Piotrek, jesteś wielki.');
  updateHUD();
}
function interactBuffet() {
  const S = G.S;
  showDialogue('Bufet „U Marcina”', 'Zapasy: kawa ' + S.inventory.coffee + ', kanapki ' + S.inventory.sandwiches +
    ', zupa ' + S.inventory.soup + ', jajka ' + S.inventory.eggs + '. Sprzedaż idzie najlepiej, gdy Marcin jest przy bufecie albo na peronie.', [
    { label: '🍳 Zrób kanapki z jajek (3 jajka → 2 kanapki)', fn: () => {
        if (S.inventory.eggs >= 3) { S.inventory.eggs -= 3; S.inventory.sandwiches += 2; toast('🥪 Gotowe. Marcin: „Śniadanie mistrzów.”'); }
        else toast('Za mało jajek. Kurnik jest przy ogrodzie.'); updateHUD(); } },
    { label: '🍲 Zjedz posiłek (zupa/kanapka)', fn: eatMeal },
    { label: '💰 Ceny i zamówienia', fn: () => openPanel('economy') },
    { label: 'Zamknij' }
  ]);
}
function eatMeal() {
  const S = G.S, c = S.chars[G.activeChar];
  if (S.inventory.soup > 0) { S.inventory.soup--; c.food = clamp(c.food + 46, 0, 100); c.mood = clamp(c.mood + 6, 0, 100); toast('🍲 Zupa Marcina. ' + c.name + ' wraca do życia.'); }
  else if (S.inventory.sandwiches > 0) { S.inventory.sandwiches--; c.food = clamp(c.food + 36, 0, 100); toast('🥪 Kanapka zjedzona. Prosto i skutecznie.'); }
  else if (S.inventory.coffee > 0) { S.inventory.coffee--; c.energy = clamp(c.energy + 22, 0, 100); c.food = clamp(c.food + 8, 0, 100); toast('☕ Kawa. Energia wraca, głód trochę mniej.'); }
  else { toast('Pusto w spiżarni! Zamów towar (B) albo idź do piekarni/sklepu.'); return; }
  updateHUD();
}
function interactLucyfer() {
  const S = G.S, L = G.lucyfer;
  const sleepingOnBoard = L.state === 'sleepBoard';
  showDialogue('Lucyfer, zawiadowca stacji', pick(Math.random, LUCYFER_LINES) +
    ' (Głód: ' + Math.round(S.lucyfer.hunger) + '%, przywiązanie: ' + Math.round(S.lucyfer.affection) + '%)', [
    { label: '🤚 Pogłaskaj', fn: () => {
        S.lucyfer.affection = clamp(S.lucyfer.affection + 4, 0, 100);
        S.chars[G.activeChar].mood = clamp(S.chars[G.activeChar].mood + 5, 0, 100);
        AudioEngine.meow(); toast('🐱 Lucyfer mruczy. Stacja działa lepiej, gdy zawiadowca jest zadowolony.'); } },
    { label: '🐟 Nakarm (karma: ' + S.inventory.catFood + ')', fn: () => {
        if (S.inventory.catFood > 0) {
          S.inventory.catFood--; S.lucyfer.hunger = clamp(S.lucyfer.hunger - 55, 0, 100);
          S.lucyfer.affection = clamp(S.lucyfer.affection + 6, 0, 100);
          AudioEngine.meow(); toast('🐱 Lucyfer je z godnością zawiadowcy.');
        } else toast('Brak karmy! Zamów w panelu budżetu (B). Lucyfer patrzy wymownie.'); updateHUD(); } },
    { label: '📸 Zrób zdjęcie' + (sleepingOnBoard ? ' (śpi na rozkładzie!)' : ''), fn: () => {
        if (L.photoCd > 0) { toast('Lucyfer ma dość paparazzi. Poczekaj chwilę.'); return; }
        L.photoCd = 45; S.stats.photosTaken++; S.lucyfer.photos++;
        const gain = sleepingOnBoard ? 5 : 2;
        S.reputation = clamp(S.reputation + gain, 0, 100);
        if (sleepingOnBoard) S.flags.lucyferPhotoDay = S.day;
        AudioEngine.tone(1900, 0.09, 0.05, 'square');
        toast(sleepingOnBoard ? '📸 Zdjęcie Lucyfera na rozkładzie idzie w świat! Reputacja +' + gain + '.'
                               : '📸 Ładne zdjęcie zawiadowcy. Reputacja +' + gain + '.');
        updateHUD(); } },
    { label: 'Zamknij' }
  ]);
}
function talkResident(n) {
  const S = G.S, r = n.def;
  S.relationships[r.id] = (S.relationships[r.id] || 0) + 0.4;
  const line = pick(Math.random, r.lines);
  const choices = [];
  const hasQuest = G.quests.some(q => q.id === 'res-' + r.id);
  if (r.quest && !hasQuest && S.questsDone.indexOf('res-' + r.id + '-' + S.day) < 0) {
    choices.push({ label: '📋 „W czym możemy pomóc?”', fn: () => {
      showDialogue(r.name, r.quest.text, [
        { label: 'Przyjmujemy zadanie', fn: () => addResidentQuest(r) },
        { label: 'Może później' }]);
    }});
  }
  choices.push({ label: 'Do zobaczenia!' });
  showDialogue(r.name + ' (' + r.role + ')', line, choices);
}
function talkPassenger(ps) {
  const S = G.S;
  if (ps.request && !ps.served) {
    if (ps.request === 'ticket') {
      showDialogue(ps.name, 'Przepraszam, gdzie kupię bilet? Kasa była zamknięta, a pociąg zaraz przyjedzie…', [
        { label: '🎟️ Sprzedaj bilet (' + S.prices.ticket + ' zł)', fn: () => {
            ps.served = true; S.money += S.prices.ticket; G.dayStats.income += S.prices.ticket;
            S.reputation = clamp(S.reputation + 1, 0, 100); AudioEngine.coin();
            toast('🎟️ Bilet sprzedany. Pasażer odetchnął.'); updateHUD(); } },
        { label: 'Wskaż kasę w dworcu', fn: () => toast('Pasażer idzie do kasy. Obsłuż go tam (E przy kasie).') }]);
      return;
    }
    if (ps.request === 'lost') {
      showDialogue(ps.name, 'Zgubiłam coś na peronie… Może leży gdzieś tutaj? Świeci się w trawie, mówili.', [
        { label: 'Poszukamy (zguba świeci na peronie)' }]);
      return;
    }
    if (ps.request === 'help') {
      showDialogue(ps.name, 'Czy ten pociąg na pewno jedzie do Zdroju? I czy zdążę na przesiadkę?', [
        { label: 'Spokojnie, wszystko wyjaśnij', fn: () => {
            ps.served = true; S.reputation = clamp(S.reputation + 2, 0, 100);
            S.chars[G.activeChar].mood = clamp(S.chars[G.activeChar].mood + 3, 0, 100);
            toast('🙂 Pasażer uspokojony. Tak się buduje reputację stacji.'); updateHUD(); } }]);
      return;
    }
  }
  showDialogue(ps.name, pick(Math.random, PASSENGER_LINES));
}
function updatePrompt() {
  const el = $('prompt'); if (!el) return;
  if (G.mode !== 'story' || G.dialogueOpen || G.modalOpen || G.panel) { el.classList.add('hidden'); return; }
  const inter = nearestInteraction();
  if (inter) { el.innerHTML = '<b>E</b> — ' + inter.label; el.classList.remove('hidden'); }
  else el.classList.add('hidden');
}
function doInteract() {
  if (G.mode !== 'story') return;
  if (G.dialogueOpen) { closeDialogue(); return; }
  const inter = nearestInteraction();
  if (inter) { AudioEngine.init(); inter.fn(); updatePrompt(); }
}
function updateHUD() {
  if (!G.S || G.mode !== 'story') return;
  const S = G.S, c = S.chars[G.activeChar];
  const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
  set('hudDay', 'Dzień ' + S.day + '/30 · ' + SEASON_NAMES[S.season]);
  set('hudClock', fmtTime(S.minutes));
  set('hudWeather', WEATHER_NAMES[S.weather].split(' ')[0]);
  $('hudWeather').title = WEATHER_NAMES[S.weather];
  set('hudMoney', '💰 ' + fmtMoney(S.money));
  set('hudRep', '⭐ ' + Math.round(S.reputation));
  set('hudClean', '🧹 ' + Math.round(S.cleanliness) + '%');
  set('hudChar', (G.activeChar === 'piotrek' ? '🧍 Piotrek' : '🧍 Marcin') + ' (Q)');
  set('hudNeeds', '⚡' + Math.round(c.energy) + ' 🍲' + Math.round(c.food) + ' 🙂' + Math.round(c.mood) +
    ' · 🐱' + Math.round(100 - S.lucyfer.hunger));
}

/* ============================ RYSOWANIE: tło świata (pre-render) ============================ */
const SEASON_COLORS = {
  wiosna: { grass: '#6fae5a', grass2: '#5d9c4c', tree: '#3e7a3a', pine: '#2c5c34', roof: null },
  lato:   { grass: '#5f9e4e', grass2: '#4e8c40', tree: '#35703a', pine: '#265430', roof: null },
  jesien: { grass: '#9a9a52', grass2: '#87854a', tree: '#c07a2e', pine: '#2c5c34', roof: null },
  zima:   { grass: '#dfe8ee', grass2: '#ccd9e2', tree: '#8a9aa4', pine: '#33503e', roof: '#eef4f8' }
};
function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
function drawTrackLine(c, x1, y1, x2, y2) {
  c.strokeStyle = '#7a7264'; c.lineWidth = 17; c.lineCap = 'round';
  c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  const len = dist(x1, y1, x2, y2), n = Math.floor(len / 26);
  c.strokeStyle = '#5a4632'; c.lineWidth = 4;
  for (let i = 0; i <= n; i++) {
    const t = i / Math.max(1, n), x = lerp(x1, x2, t), y = lerp(y1, y2, t);
    const dx = (x2 - x1) / len, dy = (y2 - y1) / len;
    c.beginPath(); c.moveTo(x - dy * 11, y + dx * 11); c.lineTo(x + dy * 11, y - dx * 11); c.stroke();
  }
  c.strokeStyle = '#c8ccd2'; c.lineWidth = 2.6;
  [-6, 6].forEach(off => {
    const dx = (x2 - x1) / len, dy = (y2 - y1) / len;
    c.beginPath(); c.moveTo(x1 - dy * off, y1 + dx * off); c.lineTo(x2 - dy * off, y2 + dx * off); c.stroke();
  });
}
function renderStoryBackground() {
  const S = G.S;
  const key = [S.season, S.weather, JSON.stringify(S.upgrades), S.flags.gardenWateredDay === S.day, Assets.loaded].join('|');
  if (G.storyBg && G.storyBgKey === key) return;
  G.storyBgKey = key;
  const cv = document.createElement('canvas');
  cv.width = WORLD.w; cv.height = WORLD.h;
  const c = cv.getContext('2d');
  const pal = SEASON_COLORS[S.season];
  const rng = mulberry32(777);
  // Trawa z plamami
  c.fillStyle = pal.grass; c.fillRect(0, 0, WORLD.w, WORLD.h);
  for (let i = 0; i < 900; i++) {
    c.fillStyle = rng() < 0.5 ? pal.grass2 : pal.grass;
    c.globalAlpha = 0.25 + rng() * 0.3;
    c.beginPath(); c.ellipse(rng() * WORLD.w, rng() * WORLD.h, 24 + rng() * 70, 14 + rng() * 34, rng() * 3, 0, TAU); c.fill();
  }
  c.globalAlpha = 1;
  // Grafiki stref (jeśli istnieją) jako miękkie tło pod rysunkiem kodem
  ZONES.forEach(z => {
    const img = asset(z.bg);
    if (img) { c.save(); c.globalAlpha = 0.34; c.beginPath(); c.rect(z.x, z.y, z.w, z.h); c.clip();
      c.drawImage(img, z.x, z.y, z.w, z.h); c.restore(); }
  });
  // Las (podłoże) i wzgórze
  c.fillStyle = S.season === 'zima' ? '#cfdde6' : '#4a7a44';
  c.globalAlpha = 0.55; c.fillRect(1830, 40, 730, 1080); c.globalAlpha = 1;
  for (let i = 0; i < 6; i++) {
    c.strokeStyle = 'rgba(90,110,70,.5)'; c.lineWidth = 3;
    c.beginPath(); c.ellipse(2280, 1400, 90 + i * 52, 55 + i * 34, 0, 0, TAU); c.stroke();
  }
  // Rzeka + mosty
  const riverGrad = c.createLinearGradient(WORLD.riverX, 0, WORLD.riverX + 130, 0);
  riverGrad.addColorStop(0, '#3a6b8a'); riverGrad.addColorStop(0.5, '#5a94b8'); riverGrad.addColorStop(1, '#3a6b8a');
  c.fillStyle = S.season === 'zima' ? '#b8d2e2' : riverGrad;
  c.fillRect(WORLD.riverX, 0, 130, WORLD.h);
  c.fillStyle = 'rgba(255,255,255,.35)';
  for (let i = 0; i < 60; i++) c.fillRect(WORLD.riverX + 8 + rng() * 110, rng() * WORLD.h, 16 + rng() * 26, 2.5);
  c.fillStyle = '#8a7a5e'; c.fillRect(WORLD.riverX - 14, 724, 158, 118); // most kolejowy (przyczółki)
  c.fillStyle = '#a08a68'; c.fillRect(WORLD.riverX - 8, 1032, 146, 62);  // kładka
  c.strokeStyle = '#6b5636'; c.lineWidth = 3;
  for (let x = WORLD.riverX - 4; x < WORLD.riverX + 140; x += 18) { c.beginPath(); c.moveTo(x, 1032); c.lineTo(x, 1094); c.stroke(); }
  // Drogi miasteczka i przejazd
  c.fillStyle = '#9a958a';
  c.fillRect(90, 352, 800, 44); c.fillRect(420, 90, 44, 560); c.fillRect(596, 620, 48, 760);
  c.fillRect(640, 880, 1150, 40); c.fillRect(1800, 880, 300, 40);
  c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 2.5; c.setLineDash([16, 14]);
  c.beginPath(); c.moveTo(90, 374); c.lineTo(890, 374); c.stroke();
  c.beginPath(); c.moveTo(620, 620); c.lineTo(620, 1380); c.stroke(); c.setLineDash([]);
  // Ścieżki
  c.strokeStyle = '#c2b28e'; c.lineWidth = 15; c.lineCap = 'round';
  c.beginPath(); c.moveTo(700, 640); c.lineTo(1230, 700); c.stroke();
  c.beginPath(); c.moveTo(1230, 900); c.lineTo(1300, 1085); c.stroke();
  c.beginPath(); c.moveTo(1760, 800); c.lineTo(2050, 1060); c.stroke();
  // Perony
  const platLvl = S.upgrades.platform;
  c.fillStyle = platLvl >= 2 ? '#c9c2b2' : platLvl === 1 ? '#b8b0a0' : '#a39a88';
  roundRect(c, 700, 694, 1080, 52, 8); c.fill();
  roundRect(c, 700, 850, 1080, 52, 8); c.fill();
  c.fillStyle = '#e8c84a';
  c.fillRect(700, 736, 1080, 5); c.fillRect(700, 856, 1080, 5);
  c.strokeStyle = 'rgba(0,0,0,.14)'; c.lineWidth = 1.5;
  for (let x = 724; x < 1780; x += 48) {
    c.beginPath(); c.moveTo(x, 696); c.lineTo(x, 744); c.stroke();
    c.beginPath(); c.moveTo(x, 852); c.lineTo(x, 900); c.stroke();
  }
  // Tory: główne + bocznica + rozjazdy (wizualne łuki)
  drawTrackLine(c, -40, WORLD.track1Y, WORLD.w + 40, WORLD.track1Y);
  drawTrackLine(c, -40, WORLD.track2Y, WORLD.w + 40, WORLD.track2Y);
  drawTrackLine(c, 500, WORLD.sidingY, 1760, WORLD.sidingY);
  c.strokeStyle = '#7a7264'; c.lineWidth = 15;
  c.beginPath(); c.moveTo(690, WORLD.track1Y); c.quadraticCurveTo(790, WORLD.track1Y + 8, 880, WORLD.track2Y); c.stroke();
  c.beginPath(); c.moveTo(1790, WORLD.track2Y); c.quadraticCurveTo(1690, WORLD.track2Y - 8, 1600, WORLD.track1Y); c.stroke();
  c.beginPath(); c.moveTo(560, WORLD.track2Y); c.quadraticCurveTo(640, 950, 760, WORLD.sidingY); c.stroke();
  // Przejazd: płyty między szynami
  c.fillStyle = '#6b6b66'; c.fillRect(596, 736, 48, 118);
  // Budynki miasteczka
  BUILDINGS.forEach(b => drawBuilding(c, b, pal));
  // Dworzec: wnętrze (podłoga, pokoje, meble) — dach rysowany dynamicznie
  drawStationInterior(c, S);
  // Ogród, kurnik, parking rowerowy
  drawGarden(c, S, pal);
  c.fillStyle = '#8a5a34'; roundRect(c, 762, 548, 86, 58, 6); c.fill();
  c.fillStyle = '#6b3f22'; c.beginPath(); c.moveTo(752, 552); c.lineTo(805, 516); c.lineTo(858, 552); c.closePath(); c.fill();
  c.fillStyle = '#3a2a1a'; c.fillRect(788, 568, 34, 38);
  label(c, 'kurnik', 805, 622);
  if (S.upgrades.bikeParking > 0) {
    c.strokeStyle = '#4a5a66'; c.lineWidth = 4;
    for (let i = 0; i < 4 + S.upgrades.bikeParking * 2; i++) {
      c.beginPath(); c.arc(1560 + i * 34, 668, 13, Math.PI, 0); c.stroke();
    }
    label(c, 'parking rowerowy', 1640, 640);
  }
  // Ławki (liczba wg ulepszenia)
  BENCH_SPOTS.forEach((b, i) => { if (i < 2 + S.upgrades.benches * 1.2) drawBench(c, b.x, b.y); });
  drawBench(c, 1020, 880); drawBench(c, 1420, 880);
  // Tablica rozkładu + znak stacji
  c.fillStyle = '#31473a'; roundRect(c, 1188, 664, 84, 46, 5); c.fill();
  c.fillStyle = '#fdf6e0'; c.font = 'bold 12px sans-serif'; c.textAlign = 'center';
  c.fillText('ROZKŁAD', 1230, 683); c.font = '10px sans-serif'; c.fillText('jazdy', 1230, 698);
  c.fillStyle = '#22301f'; roundRect(c, 1050, 648, 360, 34, 6); c.fill();
  c.fillStyle = '#fdf6e0'; c.font = 'bold 21px Georgia,serif';
  c.fillText('Przystanek Leśna', 1230, 672);
  // Drzewa
  TREES.forEach(t => drawTree(c, t, pal, 0));
  // Etykiety stref
  c.font = '600 15px sans-serif'; c.textAlign = 'left';
  ZONES.forEach(z => {
    c.fillStyle = 'rgba(20,32,26,.55)';
    const w = c.measureText(z.name).width + 18;
    roundRect(c, z.x + 12, z.y + 10, w, 26, 8); c.fill();
    c.fillStyle = '#f2ead8'; c.fillText(z.name, z.x + 21, z.y + 28);
  });
  G.storyBg = cv;
}
function label(c, text, x, y) {
  c.font = '600 12px sans-serif'; c.textAlign = 'center';
  c.fillStyle = 'rgba(20,32,26,.6)';
  const w = c.measureText(text).width + 12;
  roundRect(c, x - w / 2, y - 14, w, 20, 6); c.fill();
  c.fillStyle = '#f2ead8'; c.fillText(text, x, y);
}
function drawBuilding(c, b, pal) {
  c.fillStyle = 'rgba(0,0,0,.2)'; roundRect(c, b.x + 7, b.y + 9, b.w, b.h, 8); c.fill();
  c.fillStyle = b.wall; roundRect(c, b.x, b.y, b.w, b.h, 8); c.fill();
  c.fillStyle = pal.roof || b.roof;
  roundRect(c, b.x - 6, b.y - 6, b.w + 12, b.h * 0.62, 10); c.fill();
  c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = 2;
  for (let x = b.x + 12; x < b.x + b.w; x += 26) { c.beginPath(); c.moveTo(x, b.y - 4); c.lineTo(x, b.y + b.h * 0.6); c.stroke(); }
  // okna i drzwi
  c.fillStyle = '#b8d4e2';
  for (let i = 0; i < 3; i++) c.fillRect(b.x + 22 + i * (b.w / 3), b.y + b.h * 0.68, 30, 26);
  c.fillStyle = '#5a3f28';
  const dx = b.door === 'E' ? b.x + b.w - 34 : b.x + b.w / 2 - 17;
  c.fillRect(dx, b.y + b.h - 46, 34, 46);
  label(c, b.name, b.x + b.w / 2, b.y - 16);
}
function drawStationInterior(c, S) {
  const s = STATION;
  const facadeColors = ['#d8cbb0', '#e8dcc0', '#f2e6c8', '#fdf0d0'];
  c.fillStyle = 'rgba(0,0,0,.25)'; roundRect(c, s.x + 8, s.y + 10, s.w, s.h, 10); c.fill();
  c.fillStyle = facadeColors[S.upgrades.facade]; roundRect(c, s.x, s.y, s.w, s.h, 10); c.fill();
  // podłogi pokoi
  c.fillStyle = '#c8b28a'; c.fillRect(s.x + 14, s.y + 84, 176, s.h - 98);        // poczekalnia
  c.fillStyle = '#b8c4b8'; c.fillRect(s.x + 204, s.y + 84, 176, s.h - 98);       // kasa
  c.fillStyle = '#d8b890'; c.fillRect(s.x + 394, s.y + 84, s.w - 408, s.h - 98); // bufet
  c.fillStyle = '#c4b4d4'; c.fillRect(s.x + 14, s.y + 14, 446, 56);              // mieszkanie
  // ściany
  c.fillStyle = '#6b5636';
  stationWalls().forEach(w => c.fillRect(w.x, w.y, w.w, w.h));
  // meble: ławki poczekalni, okienko kasy, lada bufetu, stoliki, łóżko, kuchnia
  c.fillStyle = '#7a5a38';
  [0, 1, 2].forEach(i => c.fillRect(s.x + 34, s.y + 116 + i * 44, 120, 18));
  c.fillStyle = '#4a5a66'; c.fillRect(s.x + 240, s.y + 120, 110, 16);
  c.fillStyle = '#b8d4e2'; c.fillRect(s.x + 252, s.y + 96, 86, 24);
  c.fillStyle = '#8a5a34'; c.fillRect(s.x + 420, s.y + 118, 130, 22);
  const tables = 2 + S.upgrades.buffet;
  for (let i = 0; i < tables; i++) {
    c.fillStyle = '#a06838'; c.beginPath();
    c.arc(s.x + 440 + (i % 3) * 52, s.y + 182 + Math.floor(i / 3) * 44, 17, 0, TAU); c.fill();
    c.fillStyle = '#fdf6e0'; c.beginPath(); c.arc(s.x + 440 + (i % 3) * 52, s.y + 182 + Math.floor(i / 3) * 44, 6, 0, TAU); c.fill();
  }
  c.fillStyle = '#5a7ab8'; c.fillRect(s.x + 30, s.y + 24, 74, 36);   // łóżko
  c.fillStyle = '#fdf6e0'; c.fillRect(s.x + 34, s.y + 28, 22, 28);
  c.fillStyle = '#d8d2c0'; c.fillRect(s.x + 150, s.y + 22, 92, 30);  // kuchnia
  c.fillStyle = '#3a3a3a'; [162, 190, 218].forEach(x => { c.beginPath(); c.arc(s.x + x, s.y + 37, 8, 0, TAU); c.fill(); });
  c.fillStyle = '#8a5a34'; c.fillRect(s.x + 300, s.y + 26, 90, 28);  // stół mieszkania
  label(c, 'poczekalnia', s.x + 102, s.y + 104);
  label(c, 'kasa', s.x + 292, s.y + 104);
  label(c, 'bufet „U Marcina”', s.x + 485, s.y + 104);
  label(c, 'mieszkanie', s.x + 240, s.y + 66);
}
function drawGarden(c, S, pal) {
  const lvl = S.upgrades.garden;
  c.fillStyle = S.season === 'zima' ? '#d4e0e8' : '#4e7a3e';
  roundRect(c, 792, 452, 140, 84, 10); c.fill();
  const rng = mulberry32(99);
  const flowers = 14 + lvl * 16 + (S.flags.gardenWateredDay === S.day ? 12 : 0);
  const cols = ['#e86a8a', '#f2c84b', '#fdf6e0', '#b85ce8', '#e86a4a'];
  for (let i = 0; i < flowers; i++) {
    c.fillStyle = cols[i % cols.length];
    c.beginPath(); c.arc(802 + rng() * 120, 462 + rng() * 64, 3.4 + rng() * 2.4, 0, TAU); c.fill();
  }
  if (lvl >= 2) { c.fillStyle = '#8a5a34'; c.fillRect(838, 486, 48, 8); c.fillRect(856, 494, 8, 22); }
  label(c, 'ogród', 862, 446);
}
function drawBench(c, x, y) {
  c.fillStyle = '#7a5a38'; c.fillRect(x - 30, y - 7, 60, 8); c.fillRect(x - 30, y + 4, 60, 6);
  c.fillStyle = '#4a3a28'; c.fillRect(x - 26, y + 10, 6, 8); c.fillRect(x + 20, y + 10, 6, 8);
}
function drawTree(c, t, pal, sway) {
  const s = Math.sin(G.time * 1.1 + t.sway) * sway;
  c.fillStyle = 'rgba(0,0,0,.18)';
  c.beginPath(); c.ellipse(t.x + 5, t.y + t.r * 0.72, t.r * 0.95, t.r * 0.34, 0, 0, TAU); c.fill();
  c.fillStyle = '#5a4632'; c.fillRect(t.x - 3.5, t.y + t.r * 0.25, 7, t.r * 0.55);
  if (t.pine) {
    c.fillStyle = pal.pine;
    for (let i = 0; i < 3; i++) {
      const w = t.r * (1.25 - i * 0.3), yy = t.y + t.r * 0.35 - i * t.r * 0.52;
      c.beginPath(); c.moveTo(t.x - w + s * i, yy); c.lineTo(t.x + s * (i + 1), yy - t.r * 0.85); c.lineTo(t.x + w + s * i, yy); c.closePath(); c.fill();
    }
  } else {
    c.fillStyle = pal.tree;
    [[0, -0.35, 1], [-0.55, 0.05, 0.72], [0.55, 0.05, 0.72], [0, 0.18, 0.8]].forEach(([ox, oy, sc]) => {
      c.beginPath(); c.arc(t.x + ox * t.r + s, t.y + oy * t.r, t.r * sc * 0.78, 0, TAU); c.fill();
    });
    c.fillStyle = 'rgba(255,255,255,.14)';
    c.beginPath(); c.arc(t.x - t.r * 0.3 + s, t.y - t.r * 0.55, t.r * 0.34, 0, TAU); c.fill();
  }
}

/* ============================ RYSOWANIE: postacie, pociągi, klatka ============================ */
function drawPerson(c, x, y, opts) {
  // opts: {hoodie, skin, hair, dir, walk, sprite, label, scale}
  const s = opts.scale || 1;
  c.fillStyle = 'rgba(0,0,0,.25)';
  c.beginPath(); c.ellipse(x, y + 17 * s, 13 * s, 5 * s, 0, 0, TAU); c.fill();
  const img = opts.sprite ? asset(opts.sprite) : null;
  if (img) {
    const bob = Math.abs(Math.sin(opts.walk)) * 2.4;
    c.save(); c.translate(x, y - bob); c.scale(opts.dir * s, s);
    c.drawImage(img, -21, -52, 42, 70);
    c.restore();
  } else {
    const swing = Math.sin(opts.walk) * 7;
    c.strokeStyle = '#333a44'; c.lineWidth = 6.5 * s; c.lineCap = 'round';
    c.beginPath(); c.moveTo(x, y + 2 * s); c.lineTo(x + swing * s, y + 17 * s); c.stroke();
    c.beginPath(); c.moveTo(x, y + 2 * s); c.lineTo(x - swing * s, y + 17 * s); c.stroke();
    // bluza z kapturem
    c.fillStyle = opts.hoodie;
    roundRect(c, x - 11 * s, y - 26 * s, 22 * s, 30 * s, 8 * s); c.fill();
    c.strokeStyle = opts.hoodie; c.lineWidth = 6 * s;
    c.beginPath(); c.moveTo(x - 10 * s, y - 20 * s); c.lineTo(x - 14 * s - swing * 0.5 * s, y - 2 * s); c.stroke();
    c.beginPath(); c.moveTo(x + 10 * s, y - 20 * s); c.lineTo(x + 14 * s + swing * 0.5 * s, y - 2 * s); c.stroke();
    // głowa
    c.fillStyle = opts.skin || '#eec39a';
    c.beginPath(); c.arc(x, y - 35 * s, 10.5 * s, 0, TAU); c.fill();
    c.fillStyle = opts.hair || '#4a3520';
    c.beginPath(); c.arc(x, y - 38.5 * s, 10.5 * s, Math.PI * 0.95, Math.PI * 2.05); c.fill();
    c.fillStyle = '#26221e';
    c.beginPath(); c.arc(x + opts.dir * 4 * s, y - 34 * s, 1.7 * s, 0, TAU); c.fill();
  }
  if (opts.label) {
    c.font = '600 12px sans-serif'; c.textAlign = 'center';
    c.fillStyle = 'rgba(20,32,26,.62)';
    const w = c.measureText(opts.label).width + 12;
    roundRect(c, x - w / 2, y - 72 * s, w, 19, 6); c.fill();
    c.fillStyle = '#fff'; c.fillText(opts.label, x, y - 58 * s);
  }
}
function drawCat(c, x, y, L) {
  c.fillStyle = 'rgba(0,0,0,.28)';
  c.beginPath(); c.ellipse(x, y + 9, 15, 5, 0, 0, TAU); c.fill();
  const img = asset('lucyfer');
  const sleeping = L.state === 'sleep' || L.state === 'sleepBoard';
  if (img) {
    c.save(); c.translate(x, y); c.scale(L.dir, 1);
    if (sleeping) c.rotate(0.06);
    c.drawImage(img, -24, -34, 48, 44);
    c.restore();
  } else {
    const breathe = sleeping ? Math.sin(G.time * 1.8) * 1.4 : 0;
    c.fillStyle = '#1c1c22';
    c.beginPath(); c.ellipse(x, y + breathe * 0.3, sleeping ? 19 : 16, 10.5 + breathe, 0, 0, TAU); c.fill(); // tułów
    const hx = x + L.dir * 15, hy = y - (sleeping ? 2 : 8);
    c.beginPath(); c.arc(hx, hy, 9, 0, TAU); c.fill(); // głowa
    // uszy
    c.beginPath(); c.moveTo(hx - 7, hy - 6); c.lineTo(hx - 5, hy - 15); c.lineTo(hx - 1, hy - 8); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(hx + 2, hy - 8); c.lineTo(hx + 6, hy - 15); c.lineTo(hx + 8, hy - 5); c.closePath(); c.fill();
    // ogon
    c.strokeStyle = '#1c1c22'; c.lineWidth = 4.5; c.lineCap = 'round';
    const wag = Math.sin(G.time * (sleeping ? 0.8 : 3.2)) * 6;
    c.beginPath(); c.moveTo(x - L.dir * 15, y + 2);
    c.quadraticCurveTo(x - L.dir * 27, y - 6, x - L.dir * 24, y - 17 + wag); c.stroke();
    if (!sleeping) {
      c.fillStyle = '#b8e86a';
      c.beginPath(); c.arc(hx + L.dir * 3.5, hy - 1, 2, 0, TAU); c.fill();
      c.strokeStyle = '#1c1c22'; c.lineWidth = 4;
      const step = Math.sin(L.walk) * 5;
      c.beginPath(); c.moveTo(x - 8, y + 7); c.lineTo(x - 8 + step, y + 14); c.stroke();
      c.beginPath(); c.moveTo(x + 8, y + 7); c.lineTo(x + 8 - step, y + 14); c.stroke();
    }
  }
  if (sleeping) {
    c.fillStyle = 'rgba(255,255,255,.85)'; c.font = 'bold 13px sans-serif'; c.textAlign = 'center';
    const zz = (G.time * 0.7) % 1;
    c.globalAlpha = 1 - zz;
    c.fillText('z', x + 16, y - 22 - zz * 18);
    c.globalAlpha = 1;
  }
  c.font = '600 11px sans-serif'; c.textAlign = 'center';
  c.fillStyle = 'rgba(20,32,26,.62)';
  const w = c.measureText('Lucyfer 👑').width + 12;
  roundRect(c, x - w / 2, y - 52, w, 18, 6); c.fill();
  c.fillStyle = '#ffd98a'; c.fillText('Lucyfer 👑', x, y - 39);
}
function drawChicken(c, ch) {
  if (ch.onTrain) return;
  c.fillStyle = 'rgba(0,0,0,.22)';
  c.beginPath(); c.ellipse(ch.x, ch.y + 8, 10, 3.6, 0, 0, TAU); c.fill();
  const img = asset('kura');
  if (img) {
    c.save(); c.translate(ch.x, ch.y); c.scale(ch.dir, 1);
    c.drawImage(img, -16, -30, 32, 38); c.restore();
    return;
  }
  const bob = Math.abs(Math.sin(ch.walk * 2.4)) * 2.2;
  c.fillStyle = ch.traveler ? '#f2e2c8' : '#fdf6e8';
  c.beginPath(); c.ellipse(ch.x, ch.y - bob, 11.5, 9, 0, 0, TAU); c.fill();
  c.beginPath(); c.arc(ch.x + ch.dir * 10, ch.y - 8 - bob, 5.6, 0, TAU); c.fill();
  c.fillStyle = '#d84a3a';
  c.beginPath(); c.arc(ch.x + ch.dir * 9, ch.y - 14 - bob, 3, 0, TAU); c.fill();
  c.fillStyle = '#e8a02e';
  c.beginPath(); c.moveTo(ch.x + ch.dir * 15, ch.y - 8 - bob);
  c.lineTo(ch.x + ch.dir * 20, ch.y - 6 - bob); c.lineTo(ch.x + ch.dir * 15, ch.y - 4 - bob); c.closePath(); c.fill();
  c.strokeStyle = '#e8a02e'; c.lineWidth = 2;
  const step = Math.sin(ch.walk * 2.4) * 4;
  c.beginPath(); c.moveTo(ch.x - 3, ch.y + 7); c.lineTo(ch.x - 3 + step, ch.y + 13); c.stroke();
  c.beginPath(); c.moveTo(ch.x + 4, ch.y + 7); c.lineTo(ch.x + 4 - step, ch.y + 13); c.stroke();
  // ogon
  c.fillStyle = ch.traveler ? '#c98a4a' : '#e8dcc0';
  c.beginPath(); c.moveTo(ch.x - ch.dir * 10, ch.y - 4 - bob);
  c.lineTo(ch.x - ch.dir * 18, ch.y - 13 - bob); c.lineTo(ch.x - ch.dir * 15, ch.y - bob); c.closePath(); c.fill();
}
function drawStoryTrain(c, tr) {
  const spec = TRAIN_TYPES[tr.type];
  const dir = tr.dir;
  // Szyny rysowane są na laneY ± 6 (drawTrackLine) — dolna krawędź kół
  // całego składu stoi dokładnie na dolnej szynie.
  const railY = tr.laneY + 6;
  // Delikatne kołysanie CAŁEGO składu (bez rotacji i przesunięć wagonów).
  const bob = Math.sin(tr.sway) * clamp(tr.speed / 24, 0, 1) * 1.1;
  const img = asset('train-' + (tr.type === 'specjalny' ? 'osobowy' : tr.type));
  c.save();
  c.translate(tr.x, railY + bob);
  c.scale(dir, 1);
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    // Sprite to CAŁY skład: rysujemy go w naturalnych proporcjach,
    // bez doklejanych wagonów i bez dodatkowych kół.
    const aspect = img.naturalWidth / img.naturalHeight;
    const len = Math.min(240 + tr.wagons * 95, 118 * aspect);
    const h = len / aspect;
    c.fillStyle = 'rgba(0,0,0,.3)';
    c.beginPath(); c.ellipse(0, 2, len / 2, 8, 0, 0, TAU); c.fill();
    // Dolna krawędź sprite'a (koła) zakotwiczona na linii toru (y=0).
    c.drawImage(img, -len / 2, -h, len, h);
    drawTrainHeadlight(c, len / 2, -h * 0.45);
  } else {
    // Fallback bez grafiki: lokomotywa + wagony kodem, koła dolną
    // krawędzią na szynach (środek koła = railY - promień).
    const wagonLen = 118, gap = 10, locoLen = 138;
    const total = locoLen + tr.wagons * (wagonLen + gap);
    const drawUnit = (cx, isLoco, idx) => {
      const len = isLoco ? locoLen : wagonLen;
      const h = isLoco ? 62 : 56;
      const wheelR = tr.type === 'retro' && isLoco ? 13 : 10.5;
      c.fillStyle = 'rgba(0,0,0,.3)';
      c.beginPath(); c.ellipse(cx, 2, len / 2, 8, 0, 0, TAU); c.fill();
      c.fillStyle = isLoco ? spec.color : (tr.type === 'towarowy' ? ['#6b4a2f', '#54604e', '#74543a', '#4e5a66'][idx % 4] : spec.color2);
      roundRect(c, cx - len / 2, -h - wheelR, len, h, 9); c.fill();
      c.fillStyle = isLoco ? spec.color2 : spec.color;
      c.fillRect(cx - len / 2, -h * 0.42 - wheelR, len, 9);
      if (tr.type === 'retro' && isLoco) {
        c.fillStyle = '#17191d';
        c.fillRect(cx + len / 2 - 34, -h - wheelR - 22, 17, 26);           // komin
        c.beginPath(); c.arc(cx + len / 2 - 58, -h - wheelR - 4, 13, 0, TAU); c.fill(); // kocioł
        c.fillStyle = '#8a2e2e'; c.fillRect(cx - len / 2, -h - wheelR, 44, h);     // budka
      }
      c.fillStyle = '#cfe4ee';
      const wins = isLoco ? 2 : 5;
      for (let i = 0; i < wins; i++) {
        const wx = cx - len / 2 + 14 + i * ((len - 28) / Math.max(1, wins - 0.4));
        roundRect(c, wx, -h - wheelR + 12, isLoco ? 24 : 17, 19, 4); c.fill();
      }
      if (tr.type === 'towarowy' && !isLoco) {
        c.strokeStyle = 'rgba(0,0,0,.3)'; c.lineWidth = 2;
        for (let x = cx - len / 2 + 12; x < cx + len / 2 - 6; x += 16) { c.beginPath(); c.moveTo(x, -h - wheelR + 4); c.lineTo(x, -wheelR - 2); c.stroke(); }
      }
      if (tr.state === 'dwell' && tr.type !== 'towarowy') {
        c.fillStyle = '#2c3438';
        c.fillRect(cx + len / 2 - 26, -h - wheelR + 10, 18, h - 10);
        c.fillStyle = '#ffd98a'; c.fillRect(cx + len / 2 - 26, -h - wheelR + 10, 18, 5);
      }
      c.fillStyle = '#1e2126';
      [-len / 2 + 20, -len / 2 + 42, len / 2 - 42, len / 2 - 20].forEach(off => {
        const wx = cx + off;
        c.beginPath(); c.arc(wx, -wheelR, wheelR, 0, TAU); c.fill();
        c.strokeStyle = '#8a929c'; c.lineWidth = 2;
        const a = tr.x * 0.05 + wx;
        c.beginPath(); c.moveTo(wx, -wheelR); c.lineTo(wx + Math.cos(a) * (wheelR - 2.5), -wheelR + Math.sin(a) * (wheelR - 2.5)); c.stroke();
      });
      if (isLoco) drawTrainHeadlight(c, cx + len / 2 - 4, -h * 0.55 - wheelR);
    };
    for (let i = tr.wagons - 1; i >= 0; i--) {
      drawUnit(total / 2 - locoLen - gap - wagonLen / 2 - i * (wagonLen + gap), false, i + 1);
    }
    drawUnit(total / 2 - locoLen / 2, true, 0);
    c.strokeStyle = '#333'; c.lineWidth = 3;
    for (let i = 0; i < tr.wagons; i++) {
      const x1 = total / 2 - locoLen - i * (wagonLen + gap);
      c.beginPath(); c.moveTo(x1, -14); c.lineTo(x1 - gap, -14); c.stroke();
    }
  }
  c.restore();
}
function drawTrainHeadlight(c, x, y) {
  const night = darkness() > 0.35;
  c.fillStyle = night ? '#fff2b8' : '#e8e3c8';
  c.beginPath(); c.arc(x, y, 6, 0, TAU); c.fill();
  if (night) {
    const grad = c.createRadialGradient(x, y, 4, x + 190, y + 10, 200);
    grad.addColorStop(0, 'rgba(255,240,180,.4)'); grad.addColorStop(1, 'rgba(255,240,180,0)');
    c.fillStyle = grad;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + 210, y - 40); c.lineTo(x + 210, y + 55); c.closePath(); c.fill();
  }
}
function darkness() {
  if (!G.S) return 0.25;
  const m = G.S.minutes;
  if (m < 360) return 0.72;
  if (m < 480) return lerp(0.72, 0.06, (m - 360) / 120);   // świt
  if (m < 1080) return 0.04;
  if (m < 1230) return lerp(0.04, 0.62, (m - 1080) / 150); // zmierzch
  return 0.74;
}
function drawSignal(c, x, y, red) {
  c.fillStyle = '#3a4046'; c.fillRect(x - 3, y - 52, 6, 52);
  c.fillStyle = '#1e2126'; roundRect(c, x - 10, y - 82, 20, 38, 6); c.fill();
  c.fillStyle = red ? '#ff4438' : '#552222';
  c.beginPath(); c.arc(x, y - 70, 6.5, 0, TAU); c.fill();
  c.fillStyle = red ? '#224422' : '#38e86a';
  c.beginPath(); c.arc(x, y - 53, 6.5, 0, TAU); c.fill();
  if (darkness() > 0.3) {
    c.fillStyle = red ? 'rgba(255,68,56,.22)' : 'rgba(56,232,106,.2)';
    c.beginPath(); c.arc(x, y - (red ? 70 : 53), 17, 0, TAU); c.fill();
  }
}
function drawSwitchLever(c, x, y, branch, frozen) {
  c.fillStyle = '#4a4238'; roundRect(c, x - 14, y - 8, 28, 16, 4); c.fill();
  c.strokeStyle = '#2c2c2c'; c.lineWidth = 5; c.lineCap = 'round';
  const ang = branch ? -0.7 : 0.7;
  c.beginPath(); c.moveTo(x, y - 4); c.lineTo(x + Math.sin(ang) * 34, y - 4 - Math.cos(ang) * 34); c.stroke();
  c.fillStyle = frozen ? '#b8d8ee' : '#d84a3a';
  c.beginPath(); c.arc(x + Math.sin(ang) * 36, y - 4 - Math.cos(ang) * 36, 7, 0, TAU); c.fill();
  if (frozen) { c.fillStyle = 'rgba(200,230,250,.75)'; c.font = '14px sans-serif'; c.textAlign = 'center'; c.fillText('🧊', x, y - 44); }
}
function drawObject(c, o) {
  c.fillStyle = 'rgba(0,0,0,.25)';
  c.beginPath(); c.ellipse(o.x, o.y + o.r * 0.8, o.r, o.r * 0.36, 0, 0, TAU); c.fill();
  if (o.kind === 'cart') {
    c.fillStyle = '#7a8a94'; roundRect(c, o.x - 22, o.y - 18, 44, 30, 5); c.fill();
    c.fillStyle = '#b85c7a'; roundRect(c, o.x - 16, o.y - 30, 20, 16, 4); c.fill();
    c.fillStyle = '#38618a'; roundRect(c, o.x + 2, o.y - 27, 17, 13, 4); c.fill();
    c.fillStyle = '#26221e';
    [-14, 14].forEach(dx => { c.beginPath(); c.arc(o.x + dx, o.y + 14, 6, 0, TAU); c.fill(); });
    c.strokeStyle = '#4a5a66'; c.lineWidth = 3.5;
    c.beginPath(); c.moveTo(o.x - 22, o.y - 8); c.lineTo(o.x - 34, o.y - 18); c.stroke();
  } else if (o.kind === 'crate') {
    c.fillStyle = '#a87c4c'; roundRect(c, o.x - 17, o.y - 17, 34, 34, 3); c.fill();
    c.strokeStyle = '#7a5630'; c.lineWidth = 3;
    c.strokeRect(o.x - 17, o.y - 17, 34, 34);
    c.beginPath(); c.moveTo(o.x - 17, o.y - 17); c.lineTo(o.x + 17, o.y + 17); c.stroke();
    c.beginPath(); c.moveTo(o.x + 17, o.y - 17); c.lineTo(o.x - 17, o.y + 17); c.stroke();
  } else {
    c.fillStyle = '#6b7a72'; c.beginPath(); c.arc(o.x, o.y, 15, 0, TAU); c.fill();
    c.strokeStyle = '#46524c'; c.lineWidth = 3;
    c.beginPath(); c.arc(o.x, o.y, 10, 0, TAU); c.stroke();
    c.beginPath(); c.arc(o.x, o.y, 4.5, 0, TAU); c.stroke();
  }
}
function drawStory() {
  const c = G.ctx, S = G.S;
  renderStoryBackground();
  c.fillStyle = '#16211c'; c.fillRect(0, 0, G.W, G.H);
  c.save();
  c.translate(G.W / 2, G.H / 2); c.scale(G.cam.zoom, G.cam.zoom); c.translate(-G.cam.x, -G.cam.y);
  c.drawImage(G.storyBg, 0, 0);
  // Dach dworca: widoczny, gdy aktywna postać jest na zewnątrz
  const p = G.players[G.activeChar];
  const inside = p.x > STATION.x && p.x < STATION.x + STATION.w && p.y > STATION.y && p.y < STATION.y + STATION.h;
  if (!inside) {
    const pal = SEASON_COLORS[S.season];
    c.globalAlpha = 0.96;
    c.fillStyle = pal.roof || (S.upgrades.facade >= 2 ? '#7a3a2e' : '#8a4a3a');
    roundRect(c, STATION.x - 8, STATION.y - 8, STATION.w + 16, STATION.h * 0.72, 12); c.fill();
    c.strokeStyle = 'rgba(0,0,0,.16)'; c.lineWidth = 2;
    for (let x = STATION.x + 16; x < STATION.x + STATION.w; x += 30) {
      c.beginPath(); c.moveTo(x, STATION.y - 6); c.lineTo(x, STATION.y + STATION.h * 0.7); c.stroke();
    }
    c.globalAlpha = 1;
    label(c, 'Dworzec — wejście od peronu', STATION.x + STATION.w / 2, STATION.y + STATION.h * 0.8);
  }
  // Przejazd: rogatki
  const trainNear = G.trains.some(t => Math.abs(t.x - 620) < 700 && t.speed > 0.5);
  [596, 644].forEach((x, i) => {
    c.fillStyle = '#3a4046'; c.fillRect(x - 4, 716, 8, 34);
    c.save(); c.translate(x, 720); c.rotate(trainNear ? 0 : (i === 0 ? -1.15 : 1.15));
    for (let sgm = 0; sgm < 4; sgm++) {
      c.fillStyle = sgm % 2 ? '#fdf6e0' : '#d84a3a';
      c.fillRect(i === 0 ? sgm * 13 : -(sgm + 1) * 13, -3.5, 13, 7);
    }
    c.restore();
    c.fillStyle = trainNear && Math.floor(G.time * 2.4) % 2 ? '#ff4438' : '#772222';
    c.beginPath(); c.arc(x, 706, 6, 0, TAU); c.fill();
  });
  // Semafory i dźwignie
  drawSignal(c, 880, 742, G.signals.west);
  drawSignal(c, 1580, 742, G.signals.east);
  drawSwitchLever(c, 740, 706, G.switches.west, G.switches.frozenWest);
  drawSwitchLever(c, 1740, 706, G.switches.east, G.switches.frozenEast);
  // Zguba
  if (G.lostItem) {
    const pulse = 0.6 + Math.sin(G.time * 5) * 0.4;
    c.fillStyle = 'rgba(255,217,138,' + (0.35 * pulse) + ')';
    c.beginPath(); c.arc(G.lostItem.x, G.lostItem.y, 22, 0, TAU); c.fill();
    c.font = '19px sans-serif'; c.textAlign = 'center';
    c.fillText('🧣', G.lostItem.x, G.lostItem.y + 6);
  }
  // Obiekty fizyczne
  G.objects.forEach(o => drawObject(c, o));
  // Pociągi (pod postaciami na peronie, nad torami)
  G.trains.forEach(tr => drawStoryTrain(c, tr));
  // Postacie sortowane po y
  const actors = [];
  G.npcs.forEach(n => actors.push({ y: n.y, draw: () => drawPerson(c, n.x, n.y,
    { hoodie: n.def.color, dir: n.dir, walk: n.walk, label: n.def.name, hair: '#5a4632' }) }));
  G.passengers.forEach(ps => actors.push({ y: ps.y, draw: () => drawPerson(c, ps.x, ps.y,
    { hoodie: ps.color, dir: ps.dir, walk: ps.walk, sprite: 'pasazer', scale: 0.94,
      label: ps.request && !ps.served ? '❗' : null }) }));
  G.chickens.forEach(ch => { if (!ch.onTrain) actors.push({ y: ch.y, draw: () => drawChicken(c, ch) }); });
  actors.push({ y: G.lucyfer.y, draw: () => drawCat(c, G.lucyfer.x, G.lucyfer.y, G.lucyfer) });
  actors.push({ y: G.players.marcin.y, draw: () => drawPerson(c, G.players.marcin.x, G.players.marcin.y,
    { hoodie: '#2e5aa8', dir: G.players.marcin.dir, walk: G.players.marcin.walk, sprite: 'marcin',
      label: G.activeChar === 'marcin' ? 'Marcin ▼' : 'Marcin', hair: '#2c2118' }) });
  actors.push({ y: G.players.piotrek.y, draw: () => drawPerson(c, G.players.piotrek.x, G.players.piotrek.y,
    { hoodie: '#7a7f87', dir: G.players.piotrek.dir, walk: G.players.piotrek.walk, sprite: 'piotrek',
      label: G.activeChar === 'piotrek' ? 'Piotrek ▼' : 'Piotrek', hair: '#3a2a1a' }) });
  actors.sort((a, b) => a.y - b.y).forEach(a => a.draw());
  // Kołyszące się korony drzew (wiatr) — tylko bliskie, dla wydajności
  if (S.weather === 'wind' || S.weather === 'storm') {
    const pal = SEASON_COLORS[S.season];
    TREES.forEach(t => { if (dist(t.x, t.y, G.cam.x, G.cam.y) < 950) drawTree(c, t, pal, 2.6); });
  }
  drawParticles(c);
  c.restore();
  // Cykl dnia/nocy + pogoda (ekran)
  const dark = darkness();
  if (dark > 0.03) {
    c.fillStyle = 'rgba(10,16,38,' + dark + ')';
    c.fillRect(0, 0, G.W, G.H);
    // światła lamp i okien (wycinane jasnością)
    c.save(); c.globalCompositeOperation = 'lighter';
    const toScreen = (x, y) => ({ x: (x - G.cam.x) * G.cam.zoom + G.W / 2, y: (y - G.cam.y) * G.cam.zoom + G.H / 2 });
    const lampCount = 3 + S.upgrades.lighting * 2;
    LAMPS.slice(0, lampCount).forEach(l => {
      const s = toScreen(l.x, l.y - 46);
      const grad = c.createRadialGradient(s.x, s.y, 4, s.x, s.y, 130);
      grad.addColorStop(0, 'rgba(255,214,130,.5)'); grad.addColorStop(1, 'rgba(255,214,130,0)');
      c.fillStyle = grad; c.beginPath(); c.arc(s.x, s.y, 130, 0, TAU); c.fill();
    });
    const win = toScreen(STATION.x + 300, STATION.y + 150);
    const wg = c.createRadialGradient(win.x, win.y, 10, win.x, win.y, 260);
    wg.addColorStop(0, 'rgba(255,200,110,.32)'); wg.addColorStop(1, 'rgba(255,200,110,0)');
    c.fillStyle = wg; c.beginPath(); c.arc(win.x, win.y, 260, 0, TAU); c.fill();
    c.restore();
  }
  if (S.weather === 'fog') {
    c.fillStyle = 'rgba(200,212,218,.34)'; c.fillRect(0, 0, G.W, G.H);
    for (let i = 0; i < 5; i++) {
      const fx = ((G.time * 14 + i * 340) % (G.W + 420)) - 210;
      const grad = c.createRadialGradient(fx, G.H * (0.25 + i * 0.14), 20, fx, G.H * (0.25 + i * 0.14), 300);
      grad.addColorStop(0, 'rgba(225,233,238,.4)'); grad.addColorStop(1, 'rgba(225,233,238,0)');
      c.fillStyle = grad; c.fillRect(0, 0, G.W, G.H);
    }
  }
  if (S.weather === 'storm' && Math.random() < 0.006) {
    c.fillStyle = 'rgba(240,245,255,.55)'; c.fillRect(0, 0, G.W, G.H);
    AudioEngine.noise(0.7, 110, 0.16, 'lowpass');
  }
  // winieta
  const vg = c.createRadialGradient(G.W / 2, G.H / 2, Math.min(G.W, G.H) * 0.42, G.W / 2, G.H / 2, Math.max(G.W, G.H) * 0.78);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.28)');
  c.fillStyle = vg; c.fillRect(0, 0, G.W, G.H);
}
function drawParticles(c) {
  G.particles.forEach(p => {
    if (p.kind === 'rain') {
      c.strokeStyle = 'rgba(170,200,230,.65)'; c.lineWidth = 1.6;
      c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - 4, p.y + 15); c.stroke();
    } else if (p.kind === 'snow') {
      c.fillStyle = 'rgba(255,255,255,.92)';
      c.beginPath(); c.arc(p.x, p.y, p.size, 0, TAU); c.fill();
    } else if (p.kind === 'leaf') {
      c.fillStyle = 'rgba(192,122,46,.85)';
      c.save(); c.translate(p.x, p.y); c.rotate(G.time * 4 + p.phase);
      c.fillRect(-4, -2, 8, 4); c.restore();
    } else if (p.kind === 'steam') {
      c.fillStyle = 'rgba(240,244,246,' + clamp(p.life * 0.32, 0, 0.5) + ')';
      c.beginPath(); c.arc(p.x, p.y, p.size * (2 - p.life * 0.5), 0, TAU); c.fill();
    }
  });
}
/* Tło ekranu tytułowego: malowana stacja o zmierzchu + przejeżdżający pociąg. */
function drawTitleBackdrop() {
  const c = G.ctx;
  const img = asset('bg-stacja') || asset('bg-noc');
  const grad = c.createLinearGradient(0, 0, 0, G.H);
  grad.addColorStop(0, '#2c4258'); grad.addColorStop(0.55, '#c97e4e'); grad.addColorStop(0.78, '#e8b478'); grad.addColorStop(1, '#2c4634');
  c.fillStyle = grad; c.fillRect(0, 0, G.W, G.H);
  if (img) { c.globalAlpha = 0.55; c.drawImage(img, 0, 0, G.W, G.H); c.globalAlpha = 1; }
  // słońce, wzgórza, las
  c.fillStyle = '#ffe6b0'; c.beginPath(); c.arc(G.W * 0.78, G.H * 0.3, 42, 0, TAU); c.fill();
  c.fillStyle = 'rgba(44,70,52,.75)';
  c.beginPath(); c.moveTo(0, G.H * 0.72);
  for (let x = 0; x <= G.W; x += 60) c.lineTo(x, G.H * 0.72 - Math.sin(x * 0.008 + 2) * 46 - 20);
  c.lineTo(G.W, G.H); c.lineTo(0, G.H); c.closePath(); c.fill();
  const rng = mulberry32(31);
  c.fillStyle = '#1e3828';
  for (let i = 0; i < 46; i++) {
    const x = rng() * G.W, y = G.H * 0.66 + rng() * G.H * 0.12, h = 42 + rng() * 66;
    c.beginPath(); c.moveTo(x - h * 0.24, y); c.lineTo(x, y - h); c.lineTo(x + h * 0.24, y); c.closePath(); c.fill();
  }
  // budynek dworca (sylwetka z ciepłymi oknami)
  const bx = G.W * 0.5 - 170, by = G.H * 0.78 - 118;
  c.fillStyle = '#31473a'; c.fillRect(bx, by, 340, 118);
  c.fillStyle = '#22301f';
  c.beginPath(); c.moveTo(bx - 22, by); c.lineTo(bx + 170, by - 62); c.lineTo(bx + 362, by); c.closePath(); c.fill();
  c.fillStyle = '#ffd98a';
  for (let i = 0; i < 5; i++) c.fillRect(bx + 26 + i * 64, by + 34, 34, 44);
  c.fillStyle = '#fdf6e0'; c.font = 'bold 17px Georgia,serif'; c.textAlign = 'center';
  c.fillText('Przystanek Leśna', bx + 170, by + 22);
  // tory i pociąg
  const ty = G.H * 0.86;
  c.fillStyle = '#241f1a'; c.fillRect(0, ty + 16, G.W, 7);
  c.strokeStyle = '#c8ccd2'; c.lineWidth = 2.5;
  c.beginPath(); c.moveTo(0, ty + 18); c.lineTo(G.W, ty + 18); c.stroke();
  const trainX = ((G.time * 95) % (G.W + 900)) - 450;
  const fake = { type: 'osobowy', dir: 1, x: trainX, laneY: ty + 12, speed: 14, wagons: 3, state: 'approach', sway: G.time * 6 };
  const saveS = G.S; if (!G.S) G.S = { minutes: 1140 };
  drawStoryTrain(c, fake);
  G.S = saveS;
  // Lucyfer na peronie
  drawCat(c, G.W * 0.5 + 250, ty - 6, { state: 'sit', dir: -1, walk: 0 });
}

/* ============================ FREE PLAY: edytor i pociągi na grafie ============================ */
const CELL_M = 25; // 1 komórka = 25 m toru
const FREE_TOOLS = [
  ['select', '👆 Wybierz/zwrotnica'], ['straight', '━ Tor prosty'], ['curve', '╰ Łuk'],
  ['switch', '🔀 Zwrotnica'], ['crossing', '✚ Skrzyżowanie'], ['bridge', '🌉 Most'],
  ['tunnel', '🕳️ Tunel'], ['platform', '🚏 Peron'], ['station', '🏠 Budynek stacji'],
  ['house', '🏡 Dom/miasto'], ['tree', '🌲 Drzewo'], ['river', '🌊 Rzeka'], ['road', '🛣️ Droga'],
  ['signal', '🚦 Semafor (na torze)'], ['roadCrossing', '🚧 Przejazd (na torze)'], ['eraser', '🧽 Gumka']
];
function demoLayout() {
  const cells = {};
  const set = (x, y, type, rot, extra) => { cells[key2(x, y)] = Object.assign({ type, rot: rot || 0 }, extra || {}); };
  // Pętla główna 4..36 x 4..20
  for (let x = 5; x < 36; x++) { set(x, 4, 'straight', 0); set(x, 20, 'straight', 0); }
  for (let y = 5; y < 20; y++) { set(4, y, 'straight', 1); set(36, y, 'straight', 1); }
  set(4, 4, 'curve', 1); set(36, 4, 'curve', 2); set(36, 20, 'curve', 3); set(4, 20, 'curve', 0);
  set(36, 11, 'bridge', 1); set(36, 12, 'bridge', 1);
  set(4, 12, 'tunnel', 1);
  // Stacja na górze
  for (let x = 14; x <= 24; x++) set(x, 5, 'platform', 0);
  set(18, 6, 'station', 0, { name: 'Leśna' }); set(19, 6, 'station', 0); set(20, 6, 'station', 0);
  for (let x = 15; x <= 23; x += 2) set(x, 7, 'house', 0);
  // Przystanek na dole + bocznica ze zwrotnicą
  for (let x = 22; x <= 28; x++) set(x, 19, 'platform', 0);
  set(10, 20, 'switch', 0); set(10, 19, 'straight', 1); set(10, 18, 'curve', 1);
  for (let x = 11; x <= 17; x++) set(x, 18, 'straight', 0);
  set(18, 17, 'house', 0); set(14, 17, 'platform', 0);
  // Semafory i przejazd
  set(12, 4, 'straight', 0, { signal: true, signalRed: false });
  set(30, 20, 'straight', 0, { signal: true, signalRed: false });
  set(30, 20, 'straight', 0, { signal: true, signalRed: false, roadCrossing: true });
  for (let y = 21; y <= 25; y++) set(30, y, 'road', 1);
  for (let y = 13; y <= 18; y++) if (!cells[key2(30, y)]) set(30, y, 'road', 1);
  // Rzeka pod mostem + las i domy
  for (let y = 2; y <= 22; y++) { if (!cells[key2(35, y)] && y > 8 && y < 16) set(35, y, 'river', 1); if (!cells[key2(37, y)] && y > 8 && y < 16) set(37, y, 'river', 1); }
  const rng = mulberry32(2026);
  for (let i = 0; i < 90; i++) {
    const x = 1 + Math.floor(rng() * 42), y = 1 + Math.floor(rng() * 26);
    if (!cells[key2(x, y)]) set(x, y, rng() < 0.78 ? 'tree' : 'house', 0);
  }
  return { name: 'Pętla Leśnej (demo)', cells };
}
function startFree() {
  AudioEngine.init();
  G.mode = 'free';
  $('titleScreen').classList.add('hidden');
  $('hud').classList.add('hidden'); $('objective').classList.add('hidden');
  $('prompt').classList.add('hidden');
  $('freeBar').classList.remove('hidden');
  closePanel(); closeDialogue(); closeModal();
  if (!G.free) {
    const saved = deserializeLayout(LS.raw('pl_free_auto') || '');
    G.free = {
      layout: saved || demoLayout(),
      tool: 'straight', rot: 0, trains: [], selected: null,
      cam: { x: 20, y: 12, zoom: 42 }, follow: false, driver: false,
      autoStop: true, painting: false, panning: false, lastCell: null, trainSeq: 0
    };
  }
  buildFreeToolbar();
  AudioEngine.startMusic('free'); AudioEngine.setMode('free');
  toast('🛤️ Free Play: układaj tory, puszczaj pociągi. R = obrót, C = kamera za pociągiem, V = maszynista.');
}
function saveFreeAutosave() { if (G.free) LS.setRaw('pl_free_auto', serializeLayout(G.free.layout)); }
function buildFreeToolbar() {
  const tools = $('freeTools'), actions = $('freeActions');
  if (!tools || !actions) return;
  tools.innerHTML = ''; actions.innerHTML = '';
  FREE_TOOLS.forEach(([id, labelText]) => {
    const b = document.createElement('button');
    b.className = 'toolBtn' + (G.free.tool === id ? ' sel' : '');
    b.textContent = labelText; b.dataset.tool = id;
    b.onclick = () => { G.free.tool = id; AudioEngine.click(); buildFreeToolbar(); };
    tools.appendChild(b);
  });
  const act = (labelText, fn, cls) => {
    const b = document.createElement('button');
    b.className = 'toolBtn act' + (cls ? ' ' + cls : ''); b.textContent = labelText;
    b.onclick = () => { AudioEngine.init(); fn(); buildFreeToolbar(); };
    actions.appendChild(b); return b;
  };
  act('⟳ Obrót (R): ' + (G.free.rot * 90) + '°', () => { G.free.rot = (G.free.rot + 1) % 4; });
  act('🚂 + Osobowy', () => spawnFreeTrain('osobowy'));
  act('🚛 + Towarowy', () => spawnFreeTrain('towarowy'));
  act('🚂💨 + Retro parowy', () => spawnFreeTrain('retro'));
  act('⏹ Usuń pociągi', () => { G.free.trains = []; G.free.selected = null; });
  act(G.free.autoStop ? '🚏 Przystanki: TAK' : '🚏 Przystanki: NIE', () => { G.free.autoStop = !G.free.autoStop; }, G.free.autoStop ? 'on' : '');
  act(G.free.follow ? '🎥 Kamera za pociągiem: TAK' : '🎥 Kamera za pociągiem (C)', () => { G.free.follow = !G.free.follow; }, G.free.follow ? 'on' : '');
  act(G.free.driver ? '🧑‍✈️ Maszynista: TAK (W/S, Spacja=gwizd)' : '🧑‍✈️ Maszynista (V)', () => { G.free.driver = !G.free.driver; if (G.free.driver) G.free.follow = true; }, G.free.driver ? 'on' : '');
  act('🔴/🟢 Wszystkie semafory', () => {
    const cells = G.free.layout.cells;
    const anyGreen = Object.values(cells).some(c => c.signal && !c.signalRed);
    Object.values(cells).forEach(c => { if (c.signal) c.signalRed = anyGreen; });
    toast(anyGreen ? '🔴 Wszystkie semafory na STÓJ — pociągi zahamują.' : '🟢 Droga wolna!');
  });
  [1, 2, 3].forEach(n => {
    act('💾 Slot ' + n, () => { LS.setRaw('pl_free_slot' + n, serializeLayout(G.free.layout)); toast('Zapisano układ w slocie ' + n + '.'); });
    act('📂 Slot ' + n, () => {
      const l = deserializeLayout(LS.raw('pl_free_slot' + n) || '');
      if (l) { G.free.layout = l; G.free.trains = []; saveFreeAutosave(); toast('Wczytano układ ze slotu ' + n + ': ' + l.name); }
      else toast('Slot ' + n + ' jest pusty.');
    });
  });
  act('⬇ Eksport JSON', exportLayout);
  act('⬆ Import JSON', () => { const f = $('importFile'); if (f) f.click(); });
  act('🎬 Układ demo', () => { G.free.layout = demoLayout(); G.free.trains = []; saveFreeAutosave(); toast('Wczytano układ demo.'); });
  act('🗑 Wyczyść mapę', () => {
    showModal('Wyczyścić mapę?', '<p>Usunąć wszystkie tory i budynki? (Sloty zapisu zostają.)</p>',
      [{ label: 'Tak, wyczyść', fn: () => { G.free.layout = { name: 'Mój układ', cells: {} }; G.free.trains = []; saveFreeAutosave(); } }, { label: 'Anuluj' }]);
  });
  act('❓ Pomoc', () => openPanel('help'));
  act('☰ Menu', () => toTitle());
  updateFreeInfo();
}
function updateFreeInfo() {
  const el = $('freeInfo'); if (!el || !G.free) return;
  const sel = G.free.selected;
  const stops = stopCells(G.free.layout.cells).size;
  el.textContent = 'Układ: ' + G.free.layout.name + ' · komórek: ' + Object.keys(G.free.layout.cells).length +
    ' · przystanków: ' + stops + ' · pociągów: ' + G.free.trains.length +
    (sel ? ' · wybrany: ' + TRAIN_TYPES[sel.type].name + ' ' + Math.round(sel.speed * 3.6) + ' km/h' +
      (sel.state === 'dwell' ? ' (postój)' : '') + (G.free.driver ? ' · nastawnik ' + Math.round(sel.throttle * 100) + '% hamulec ' + Math.round(sel.brake * 100) + '%' : '') : '') +
    ' · kółko = zoom, prawy przycisk = przesuwanie';
}
function exportLayout() {
  const blob = new Blob([serializeLayout(G.free.layout)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'przystanek-lesna-uklad.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('⬇ Wyeksportowano układ jako JSON.');
}
function freeCellAtScreen(sx, sy) {
  const f = G.free;
  const wx = (sx - G.W / 2) / f.cam.zoom + f.cam.x;
  const wy = (sy - G.H / 2) / f.cam.zoom + f.cam.y;
  return { x: Math.floor(wx), y: Math.floor(wy), wx, wy };
}
function applyFreeTool(cellPos) {
  const f = G.free, cells = f.layout.cells, k = key2(cellPos.x, cellPos.y);
  const tool = f.tool;
  if (tool === 'select') {
    const c = cells[k];
    // najpierw pociągi
    const clicked = f.trains.find(tr => { const pt = trackStatePoint(tr.st); return Math.floor(pt.x) === cellPos.x && Math.floor(pt.y) === cellPos.y; });
    if (clicked) { f.selected = clicked; toast('Wybrano pociąg: ' + TRAIN_TYPES[clicked.type].name + '. V = maszynista, C = kamera.'); updateFreeInfo(); return; }
    if (c && c.type === 'switch') { c.branch = !c.branch; AudioEngine.thud(); toast('🔀 Zwrotnica → ' + (c.branch ? 'odgałęzienie' : 'prosto') + '.'); }
    else if (c && c.signal) { c.signalRed = !c.signalRed; AudioEngine.click(); toast(c.signalRed ? '🔴 Semafor: STÓJ' : '🟢 Semafor: jedź'); }
    else if (c) toast('Komórka ' + k + ': ' + c.type + (c.name ? ' (' + c.name + ')' : ''));
    saveFreeAutosave();
    return;
  }
  if (tool === 'eraser') { delete cells[k]; saveFreeAutosave(); return; }
  if (tool === 'signal' || tool === 'roadCrossing') {
    const c = cells[k];
    if (isTrackCell(c)) {
      if (tool === 'signal') { c.signal = !c.signal; c.signalRed = false; }
      else c.roadCrossing = !c.roadCrossing;
      AudioEngine.click(); saveFreeAutosave();
    } else if (f.lastCell !== k) toast('Semafor/przejazd stawia się na komórce toru.');
    return;
  }
  const prev = cells[k];
  cells[k] = { type: tool, rot: f.rot,
    signal: prev && isTrackCell({ type: tool }) ? !!prev.signal : false,
    signalRed: prev ? !!prev.signalRed : false,
    roadCrossing: prev ? !!prev.roadCrossing : false, branch: false, name: prev ? prev.name || '' : '' };
  saveFreeAutosave();
}
function spawnFreeTrain(type) {
  const f = G.free, cells = f.layout.cells;
  // Znajdź komórkę toru z połączonym sąsiadem, najlepiej przy peronie / na prostej.
  const graph = buildTrackGraph(cells);
  const stops = stopCells(cells);
  let best = null;
  for (const k in graph) {
    if (!graph[k].length) continue;
    const score = (stops.has(k) ? 10 : 0) + (cells[k].type === 'straight' ? 3 : 0) - f.trains.length;
    if (!best || score > best.score) best = { k, score };
  }
  if (!best) { toast('Najpierw ułóż tory! Pociąg potrzebuje co najmniej dwóch połączonych komórek.'); return null; }
  const { x, y } = parseKey(best.k);
  const exit = graph[best.k][0].exitPort;
  const spec = TRAIN_TYPES[type];
  const tr = {
    id: ++f.trainSeq, type, wagons: spec.wagons, mass: spec.mass, power: spec.power, vmax: spec.vmax,
    st: { cx: x, cy: y, entry: oppositePort(exit), exit, t: 0.5 },
    speed: 0, throttle: 0, brake: 0, state: 'run', dwell: 0, skipStopKey: null,
    trail: [], sway: Math.random() * TAU, clackAcc: 0, route: null, colorSeed: f.trainSeq
  };
  f.trains.push(tr); f.selected = tr;
  AudioEngine.whistle(type === 'retro');
  toast('🚂 Puszczono pociąg: ' + spec.name + ' (masa ' + spec.mass + ' t). Hamuje przed czerwonym semaforem i na przystankach.');
  updateFreeInfo();
  return tr;
}
function updateFree(dt) {
  const f = G.free;
  // Kamera: WASD/strzałki (gdy nie maszynista), podążanie za pociągiem
  if (f.follow && f.selected) {
    const pt = trackStatePoint(f.selected.st);
    f.cam.x = lerp(f.cam.x, pt.x, 1 - Math.pow(0.002, dt));
    f.cam.y = lerp(f.cam.y, pt.y, 1 - Math.pow(0.002, dt));
  } else if (!f.driver) {
    const sp = 14 * dt * (42 / f.cam.zoom);
    if (G.keys['a'] || G.keys['arrowleft']) f.cam.x -= sp;
    if (G.keys['d'] || G.keys['arrowright']) f.cam.x += sp;
    if (G.keys['w'] || G.keys['arrowup']) f.cam.y -= sp;
    if (G.keys['s'] || G.keys['arrowdown']) f.cam.y += sp;
  }
  const stops = stopCells(f.layout.cells);
  f.trains.forEach(tr => updateFreeTrain(tr, dt, stops));
  // para retro
  f.trains.forEach(tr => {
    if (tr.type === 'retro' && tr.speed > 0.5 && Math.random() < dt * 16 * G.particleScale && G.particles.length < 420) {
      const pt = trackStatePoint(tr.st);
      G.particles.push({ kind: 'steam', x: pt.x, y: pt.y, vx: 0, vy: -0.7, life: 1.4, size: 0.34, phase: 0, free: true });
    }
  });
  G.freeInfoTimer = (G.freeInfoTimer || 0) - dt;
  if (G.freeInfoTimer <= 0) { G.freeInfoTimer = 0.3; updateFreeInfo(); }
}
function updateFreeTrain(tr, dt, stops) {
  const f = G.free, cells = f.layout.cells;
  const isDriver = f.driver && f.selected === tr;
  if (tr.state === 'dwell') {
    tr.dwell -= dt; tr.brake = 1; tr.throttle = 0;
    if (tr.dwell <= 0) {
      tr.state = 'run';
      AudioEngine.whistle(tr.type === 'retro');
      toast('🚂 ' + TRAIN_TYPES[tr.type].name + ' rusza z przystanku.');
    }
  } else if (isDriver) {
    // Tryb maszynisty: W/S nastawnik i hamulec (przytrzymaj), Spacja gwizd.
    if (G.keys['w'] || G.keys['arrowup']) tr.throttle = clamp(tr.throttle + dt * 0.55, 0, 1);
    if (G.keys['s'] || G.keys['arrowdown']) { tr.throttle = clamp(tr.throttle - dt * 0.8, 0, 1); tr.brake = clamp(tr.brake + dt * 0.7, 0, 1); }
    if (!G.keys['s'] && !G.keys['arrowdown']) tr.brake = clamp(tr.brake - dt * 0.5, 0, 1);
  } else {
    // Automatyka: fizyka + hamowanie przed semaforem / przystankiem / końcem toru.
    const look = lookaheadStopDistance(cells, tr.st, {
      wantStop: f.autoStop, stops, skipStopKey: tr.skipStopKey, maxCells: 80
    });
    const distM = look.dist === Infinity ? Infinity : look.dist * CELL_M;
    const bd = brakingDistance(tr.speed, {});
    let throttle = 0, brake = 0;
    if (distM < bd * 1.35 + 18) {
      brake = brakeLevelForStop(tr.speed, Math.max(0.5, distM), {});
      if (distM < 1.6 && tr.speed < 0.45) {
        tr.speed = 0; brake = 1;
        if (look.reason === 'station') {
          tr.state = 'dwell'; tr.dwell = 6; tr.skipStopKey = look.key;
          AudioEngine.bell();
          toast('🚏 ' + TRAIN_TYPES[tr.type].name + ' zatrzymał się na przystanku. Postój 6 s.');
        } else if (look.reason === 'signal' && !tr.signalToast) {
          tr.signalToast = true;
          toast('🔴 Pociąg stoi przed semaforem. Kliknij semafor narzędziem „Wybierz”, by dać zielone.');
        } else if (look.reason === 'end' && !tr.endToast) {
          tr.endToast = true;
          toast('🛑 Koniec toru — pociąg zatrzymał się przed kozłem oporowym. Dorysuj tory albo usuń pociąg.');
        }
      }
    } else if (tr.speed < tr.vmax * 0.82) throttle = 0.85;
    if (look.reason !== 'signal') tr.signalToast = false;
    if (look.reason !== 'end') tr.endToast = false;
    tr.throttle = throttle; tr.brake = brake;
  }
  // Fizyka + ruch po grafie (czas pociągu ×1,7 względem edytora)
  const dtT = tr.state === 'dwell' ? dt : dt * 1.7;
  const res = trainPhysicsStep(tr, dtT, {});
  const moveCells = res.moved / CELL_M;
  if (moveCells > 0) {
    const adv = advanceOnTrack(cells, tr.st, moveCells, tr.route, (nx, ny) => {
      if (tr.skipStopKey && tr.skipStopKey !== key2(nx, ny)) tr.skipStopKey = null;
      const cell = cells[key2(nx, ny)];
      if (cell && cell.roadCrossing) AudioEngine.bell();
    });
    if (adv.atEnd && tr.speed > 0.4) { tr.speed = 0; }
    // Ślad dla wagonów (sprzęgi): punkty co ~0,35 komórki
    const pt = trackStatePoint(tr.st);
    const last = tr.trail[0];
    if (!last || dist(pt.x, pt.y, last.x, last.y) > 0.3) {
      tr.trail.unshift({ x: pt.x, y: pt.y, angle: pt.angle });
      if (tr.trail.length > 220) tr.trail.pop();
    }
    tr.clackAcc += res.moved;
    if (tr.clackAcc > 12.5 && tr.speed > 1.5) { tr.clackAcc = 0; AudioEngine.clack(clamp(tr.speed / 25, 0, 1)); }
    if (tr.brake > 0.5 && tr.speed > 4 && Math.random() < dt * 2) AudioEngine.brakeSqueal(tr.brake);
  }
  tr.sway += dt * (2 + tr.speed * 0.5);
}

/* ============================ FREE PLAY: rysowanie ============================ */
function drawFree() {
  const c = G.ctx, f = G.free, cells = f.layout.cells;
  c.fillStyle = '#527a4a'; c.fillRect(0, 0, G.W, G.H);
  c.save();
  c.translate(G.W / 2, G.H / 2); c.scale(f.cam.zoom, f.cam.zoom); c.translate(-f.cam.x, -f.cam.y);
  const x0 = Math.floor(f.cam.x - G.W / 2 / f.cam.zoom) - 1, x1 = Math.ceil(f.cam.x + G.W / 2 / f.cam.zoom) + 1;
  const y0 = Math.floor(f.cam.y - G.H / 2 / f.cam.zoom) - 1, y1 = Math.ceil(f.cam.y + G.H / 2 / f.cam.zoom) + 1;
  // szachownica trawy + siatka
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    if ((x + y) % 2 === 0) { c.fillStyle = 'rgba(255,255,255,.045)'; c.fillRect(x, y, 1, 1); }
  }
  c.strokeStyle = 'rgba(20,40,26,.28)'; c.lineWidth = 1 / f.cam.zoom;
  c.beginPath();
  for (let x = x0; x <= x1; x++) { c.moveTo(x, y0); c.lineTo(x, y1); }
  for (let y = y0; y <= y1; y++) { c.moveTo(x0, y); c.lineTo(x1, y); }
  c.stroke();
  // komórki nietorowe pod torami
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const cell = cells[key2(x, y)];
    if (cell && !isTrackCell(cell)) drawFreeCellBase(c, x, y, cell);
  }
  // tory
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const cell = cells[key2(x, y)];
    if (cell && isTrackCell(cell)) drawFreeTrackCell(c, x, y, cell);
  }
  // pociągi
  f.trains.forEach(tr => drawFreeTrain(c, tr));
  // cząsteczki (para)
  G.particles.forEach(p => {
    if (!p.free) return;
    c.fillStyle = 'rgba(240,244,246,' + clamp(p.life * 0.3, 0, 0.45) + ')';
    c.beginPath(); c.arc(p.x, p.y - (1.4 - p.life) * 0.5, p.size * (2 - p.life * 0.6), 0, TAU); c.fill();
  });
  // podświetlenie komórki pod kursorem
  if (G.mouse.inside) {
    const cp = freeCellAtScreen(G.mouse.x, G.mouse.y);
    c.strokeStyle = 'rgba(255,217,138,.95)'; c.lineWidth = 2.4 / f.cam.zoom;
    c.strokeRect(cp.x + 0.03, cp.y + 0.03, 0.94, 0.94);
  }
  c.restore();
  // lekka winieta
  const vg = c.createRadialGradient(G.W / 2, G.H / 2, Math.min(G.W, G.H) * 0.45, G.W / 2, G.H / 2, Math.max(G.W, G.H) * 0.8);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.22)');
  c.fillStyle = vg; c.fillRect(0, 0, G.W, G.H);
}
function drawFreeCellBase(c, x, y, cell) {
  if (cell.type === 'river') {
    c.fillStyle = '#4a86ad'; c.fillRect(x, y, 1, 1);
    c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = 0.045;
    c.beginPath(); c.moveTo(x + 0.15, y + 0.35 + Math.sin(G.time * 2 + x + y) * 0.05);
    c.lineTo(x + 0.85, y + 0.35 + Math.cos(G.time * 2 + x) * 0.05); c.stroke();
  } else if (cell.type === 'road') {
    c.fillStyle = '#7d7a72'; c.fillRect(x, y, 1, 1);
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 0.05; c.setLineDash([0.18, 0.14]);
    c.beginPath();
    if (cell.rot % 2 === 0) { c.moveTo(x, y + 0.5); c.lineTo(x + 1, y + 0.5); }
    else { c.moveTo(x + 0.5, y); c.lineTo(x + 0.5, y + 1); }
    c.stroke(); c.setLineDash([]);
  } else if (cell.type === 'platform') {
    c.fillStyle = '#c9c2b2'; roundRect(c, x + 0.04, y + 0.14, 0.92, 0.72, 0.08); c.fill();
    c.fillStyle = '#e8c84a'; c.fillRect(x + 0.04, y + 0.2, 0.92, 0.07); c.fillRect(x + 0.04, y + 0.73, 0.92, 0.07);
    c.fillStyle = '#31473a'; c.font = '600 0.3px sans-serif'; c.textAlign = 'center';
    c.fillText('🚏', x + 0.5, y + 0.62);
  } else if (cell.type === 'station' || cell.type === 'house') {
    const isStation = cell.type === 'station';
    c.fillStyle = 'rgba(0,0,0,.22)'; roundRect(c, x + 0.1, y + 0.14, 0.86, 0.8, 0.09); c.fill();
    c.fillStyle = isStation ? '#e8dcc0' : '#e2d8c2'; roundRect(c, x + 0.06, y + 0.08, 0.88, 0.84, 0.09); c.fill();
    c.fillStyle = isStation ? '#7a3a2e' : ['#8a4a3a', '#3e5c50', '#3a5a7a', '#a05a2c'][(x * 7 + y * 13) % 4 < 0 ? 0 : Math.abs(x * 7 + y * 13) % 4];
    roundRect(c, x + 0.03, y + 0.04, 0.94, 0.58, 0.1); c.fill();
    c.fillStyle = '#b8d4e2';
    c.fillRect(x + 0.18, y + 0.68, 0.2, 0.18); c.fillRect(x + 0.62, y + 0.68, 0.2, 0.18);
    if (cell.name) {
      c.fillStyle = '#22301f'; c.font = 'bold 0.26px Georgia,serif'; c.textAlign = 'center';
      c.fillText(cell.name, x + 0.5, y + 0.42);
    }
  } else if (cell.type === 'tree') {
    const pal = SEASON_COLORS.lato;
    drawTree(c, { x: x + 0.5, y: y + 0.55, r: 0.42, pine: ((x + y) % 2 === 0), sway: x + y }, pal, 0.012);
  }
}
function drawFreeTrackCell(c, x, y, cell) {
  if (cell.type === 'bridge') {
    c.fillStyle = '#4a86ad'; c.fillRect(x, y, 1, 1);
    c.fillStyle = '#8a7a5e';
    if (cell.rot % 2 === 0) c.fillRect(x, y + 0.24, 1, 0.52); else c.fillRect(x + 0.24, y, 0.52, 1);
  }
  if (cell.type === 'tunnel') {
    c.fillStyle = '#5a6b52'; c.fillRect(x, y, 1, 1);
    c.fillStyle = '#2c2c30';
    c.beginPath(); c.arc(x + 0.5, y + 0.62, 0.34, Math.PI, 0); c.fill();
    c.fillRect(x + 0.16, y + 0.62, 0.68, 0.3);
  }
  const ports = cellPorts(cell);
  const pairs = [];
  if (cell.type === 'crossing') pairs.push(['W', 'E'], ['N', 'S']);
  else if (cell.type === 'switch') {
    const stem = ports[0];
    ports.slice(1).forEach(p => pairs.push([stem, p]));
  } else pairs.push([ports[0], ports[1]]);
  pairs.forEach(([a, b], pi) => {
    const activeBranch = cell.type !== 'switch' || (cell.branch ? pi === 1 : pi === 0);
    // podsypka
    c.strokeStyle = activeBranch ? '#7a7264' : '#6b6558';
    c.lineWidth = 0.34; c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i <= 10; i++) {
      const p = segmentPoint(a, b, i / 10);
      if (i === 0) c.moveTo(x + p.x, y + p.y); else c.lineTo(x + p.x, y + p.y);
    }
    c.stroke();
    // podkłady
    c.strokeStyle = '#5a4632'; c.lineWidth = 0.07;
    for (let i = 0; i <= 4; i++) {
      const p = segmentPoint(a, b, i / 4);
      const nx = Math.cos(p.angle + Math.PI / 2), ny = Math.sin(p.angle + Math.PI / 2);
      c.beginPath(); c.moveTo(x + p.x - nx * 0.17, y + p.y - ny * 0.17);
      c.lineTo(x + p.x + nx * 0.17, y + p.y + ny * 0.17); c.stroke();
    }
    // szyny
    [-0.085, 0.085].forEach(off => {
      c.strokeStyle = activeBranch ? '#d4d9de' : '#9aa0a6'; c.lineWidth = 0.045;
      c.beginPath();
      for (let i = 0; i <= 10; i++) {
        const p = segmentPoint(a, b, i / 10);
        const nx = Math.cos(p.angle + Math.PI / 2) * off, ny = Math.sin(p.angle + Math.PI / 2) * off;
        if (i === 0) c.moveTo(x + p.x + nx, y + p.y + ny); else c.lineTo(x + p.x + nx, y + p.y + ny);
      }
      c.stroke();
    });
  });
  if (cell.type === 'switch') {
    c.fillStyle = cell.branch ? '#ffd98a' : '#b7e4a8';
    c.beginPath(); c.arc(x + 0.5, y + 0.5, 0.11, 0, TAU); c.fill();
    c.fillStyle = '#22301f'; c.font = 'bold 0.2px sans-serif'; c.textAlign = 'center';
    c.fillText(cell.branch ? '↱' : '→', x + 0.5, y + 0.57);
  }
  if (cell.roadCrossing) {
    c.fillStyle = '#6b6b66'; c.fillRect(x + 0.32, y, 0.36, 1);
    c.strokeStyle = '#fdf6e0'; c.lineWidth = 0.06;
    c.beginPath(); c.moveTo(x + 0.14, y + 0.14); c.lineTo(x + 0.34, y + 0.34);
    c.moveTo(x + 0.34, y + 0.14); c.lineTo(x + 0.14, y + 0.34); c.stroke();
    const trainNear = G.free.trains.some(tr => { const pt = trackStatePoint(tr.st); return dist(pt.x, pt.y, x + 0.5, y + 0.5) < 5 && tr.speed > 0.5; });
    c.fillStyle = trainNear && Math.floor(G.time * 2.4) % 2 ? '#ff4438' : '#772222';
    c.beginPath(); c.arc(x + 0.86, y + 0.16, 0.09, 0, TAU); c.fill();
  }
  if (cell.signal) {
    c.fillStyle = '#1e2126'; roundRect(c, x + 0.72, y + 0.58, 0.22, 0.34, 0.05); c.fill();
    c.fillStyle = cell.signalRed ? '#ff4438' : '#552222';
    c.beginPath(); c.arc(x + 0.83, y + 0.68, 0.07, 0, TAU); c.fill();
    c.fillStyle = cell.signalRed ? '#224422' : '#38e86a';
    c.beginPath(); c.arc(x + 0.83, y + 0.83, 0.07, 0, TAU); c.fill();
  }
}
function drawFreeTrain(c, tr) {
  const spec = TRAIN_TYPES[tr.type];
  const locoPt = trackStatePoint(tr.st);
  const img = asset('train-' + tr.type);
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    // Sprite to CAŁY skład: naturalne proporcje, jeden obrót wzdłuż toru,
    // bez doklejanych wagonów i bez niezależnych przesunięć.
    const aspect = img.naturalWidth / img.naturalHeight;
    const len = Math.min(1.9 + tr.wagons * 1.82, 0.92 * aspect);
    const wid = len / aspect;
    // Przód składu przy punkcie lokomotywy, środek cofnięty wzdłuż toru.
    const back = len / 2 - 0.95;
    const cx = locoPt.x - Math.cos(locoPt.angle) * back;
    const cy = locoPt.y - Math.sin(locoPt.angle) * back;
    // Delikatne kołysanie boczne całego składu.
    const sway = Math.sin(tr.sway) * clamp(tr.speed / 24, 0, 1) * 0.02;
    c.save(); c.translate(cx, cy); c.rotate(locoPt.angle); c.translate(0, sway);
    c.fillStyle = 'rgba(0,0,0,.3)'; roundRect(c, -len / 2 + 0.04, -wid / 2 + 0.07, len, wid, 0.12); c.fill();
    c.drawImage(img, -len / 2, -wid / 2, len, wid);
    if (G.free.selected === tr) {
      c.strokeStyle = 'rgba(255,217,138,.95)'; c.lineWidth = 0.05;
      roundRect(c, -len / 2 - 0.09, -wid / 2 - 0.09, len + 0.18, wid + 0.18, 0.16); c.stroke();
    }
    c.restore();
    return;
  }
  // Fallback bez grafiki: wagony kodem wzdłuż śladu toru (zakręty),
  // bez kołysania pojedynczych wagonów.
  const wagonAt = behind => {
    let acc = 0, prev = locoPt;
    for (let i = 0; i < tr.trail.length; i++) {
      const p = tr.trail[i];
      const seg = dist(prev.x, prev.y, p.x, p.y);
      if (acc + seg >= behind) {
        const t = seg > 0 ? (behind - acc) / seg : 0;
        return { x: lerp(prev.x, p.x, t), y: lerp(prev.y, p.y, t), angle: p.angle };
      }
      acc += seg; prev = p;
    }
    const last = tr.trail[tr.trail.length - 1];
    if (last) return { x: last.x - Math.cos(last.angle) * (behind - acc), y: last.y - Math.sin(last.angle) * (behind - acc), angle: last.angle };
    return { x: locoPt.x - Math.cos(locoPt.angle) * behind, y: locoPt.y - Math.sin(locoPt.angle) * behind, angle: locoPt.angle };
  };
  const drawUnit = (pt, isLoco, idx) => {
    const len = isLoco ? 1.9 : 1.65, wid = 0.52;
    c.save(); c.translate(pt.x, pt.y); c.rotate(pt.angle);
    c.fillStyle = 'rgba(0,0,0,.3)'; roundRect(c, -len / 2 + 0.04, -wid / 2 + 0.07, len, wid, 0.12); c.fill();
    c.fillStyle = isLoco ? spec.color : (tr.type === 'towarowy' ? ['#6b4a2f', '#54604e', '#74543a', '#4e5a66'][(idx + tr.colorSeed) % 4] : spec.color2);
    roundRect(c, -len / 2, -wid / 2, len, wid, 0.13); c.fill();
    c.fillStyle = isLoco ? spec.color2 : spec.color;
    roundRect(c, -len / 2 + 0.12, -wid / 2 + 0.09, len - 0.24, wid - 0.18, 0.09); c.fill();
    if (isLoco) {
      c.fillStyle = '#22303a'; roundRect(c, len / 2 - 0.52, -wid / 2 + 0.07, 0.34, wid - 0.14, 0.06); c.fill(); // kabina
      if (tr.type === 'retro') { c.fillStyle = '#17191d'; c.beginPath(); c.arc(len / 2 - 0.2, 0, 0.13, 0, TAU); c.fill(); }
      c.fillStyle = '#fff2b8'; c.beginPath(); c.arc(len / 2 - 0.03, 0, 0.07, 0, TAU); c.fill();
    } else if (tr.type !== 'towarowy') {
      c.fillStyle = 'rgba(34,48,58,.75)';
      for (let i = 0; i < 5; i++) c.fillRect(-len / 2 + 0.18 + i * 0.3, -wid / 2 + 0.05, 0.17, 0.09);
    }
    if (G.free.selected === tr && isLoco) {
      c.strokeStyle = 'rgba(255,217,138,.95)'; c.lineWidth = 0.05;
      roundRect(c, -len / 2 - 0.09, -wid / 2 - 0.09, len + 0.18, wid + 0.18, 0.16); c.stroke();
    }
    c.restore();
  };
  for (let i = tr.wagons - 1; i >= 0; i--) drawUnit(wagonAt(1.15 + i * 1.82), false, i + 1);
  drawUnit(locoPt, true, 0);
}

/* ============================ WEJŚCIE: klawiatura, mysz, dotyk ============================ */
function setupInput() {
  window.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].indexOf(k) >= 0) e.preventDefault();
    if (e.repeat) { G.keys[k] = true; return; }
    G.keys[k] = true;
    AudioEngine.init();
    if (k === 'f9') {
      e.preventDefault();
      G.hudVisible = !G.hudVisible;
      $('hud').classList.toggle('hidden', !G.hudVisible || G.mode !== 'story');
      $('objective').classList.toggle('hidden', !G.hudVisible || G.mode !== 'story');
      return;
    }
    if (k === 'n') { G.settings.muted = !G.settings.muted; applySettings(); saveSettings(); toast(G.settings.muted ? '🔇 Wyciszono' : '🔊 Dźwięk włączony'); return; }
    if (G.mode === 'story') {
      if (k === 'e') doInteract();
      else if (k === 'q' && !G.dialogueOpen) {
        G.activeChar = G.activeChar === 'piotrek' ? 'marcin' : 'piotrek';
        AudioEngine.click();
        toast('Aktywna postać: ' + G.S.chars[G.activeChar].name + (G.activeChar === 'piotrek' ? ' (technika, zwrotnice)' : ' (pasażerowie, bufet)'));
        updateHUD(); updatePrompt();
      }
      else if (k === 't') togglePanel('schedule');
      else if (k === 'j') togglePanel('quests');
      else if (k === 'b') togglePanel('economy');
      else if (k === 'm') togglePanel('map');
      else if (k === 'h') togglePanel('help');
      else if (k === 'escape') {
        if (G.dialogueOpen) closeDialogue();
        else if (G.panel) closePanel();
        else if (!G.modalOpen) { saveStory(true); toTitle(); }
      }
    } else if (G.mode === 'free') {
      if (k === 'r') { G.free.rot = (G.free.rot + 1) % 4; buildFreeToolbar(); }
      else if (k === 'c') { G.free.follow = !G.free.follow; buildFreeToolbar(); }
      else if (k === 'v') { G.free.driver = !G.free.driver; if (G.free.driver) G.free.follow = true; buildFreeToolbar(); toast(G.free.driver ? '🧑‍✈️ Tryb maszynisty: W = nastawnik, S = hamulec, Spacja = gwizd.' : 'Automatyka włączona.'); }
      else if (k === ' ') { if (G.free.selected) AudioEngine.whistle(G.free.selected.type === 'retro'); }
      else if (k === 'h') togglePanel('help');
      else if (k === 'escape') { if (G.panel) closePanel(); else if (!G.modalOpen) toTitle(); }
    } else if (G.mode === 'title' && k === 'escape' && G.panel) closePanel();
  });
  window.addEventListener('keyup', e => { G.keys[e.key.toLowerCase()] = false; });
  const cv = G.canvas;
  cv.addEventListener('mousemove', e => {
    const r = cv.getBoundingClientRect();
    const nx = e.clientX - r.left, ny = e.clientY - r.top;
    if (G.mode === 'free' && G.free) {
      if (G.free.panning) {
        G.free.cam.x -= (nx - G.mouse.x) / G.free.cam.zoom;
        G.free.cam.y -= (ny - G.mouse.y) / G.free.cam.zoom;
        G.free.follow = false;
      } else if (G.free.painting) {
        const cp = freeCellAtScreen(nx, ny);
        const ck = key2(cp.x, cp.y);
        if (ck !== G.free.lastCell) { G.free.lastCell = ck; applyFreeTool(cp); }
      }
    }
    G.mouse.x = nx; G.mouse.y = ny; G.mouse.inside = true;
  });
  cv.addEventListener('mousedown', e => {
    AudioEngine.init();
    const r = cv.getBoundingClientRect();
    G.mouse.x = e.clientX - r.left; G.mouse.y = e.clientY - r.top; G.mouse.down = true;
    if (G.mode === 'free' && G.free) {
      if (e.button === 2 || e.button === 1) { G.free.panning = true; }
      else {
        G.free.painting = true;
        const cp = freeCellAtScreen(G.mouse.x, G.mouse.y);
        G.free.lastCell = key2(cp.x, cp.y);
        applyFreeTool(cp);
      }
    } else if (G.mode === 'story') {
      doInteract();
    }
  });
  window.addEventListener('mouseup', () => {
    G.mouse.down = false;
    if (G.free) { G.free.painting = false; G.free.panning = false; G.free.lastCell = null; }
  });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('mouseleave', () => { G.mouse.inside = false; });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (G.mode === 'free' && G.free) {
      G.free.cam.zoom = clamp(G.free.cam.zoom * (e.deltaY < 0 ? 1.13 : 0.885), 13, 110);
    } else if (G.mode === 'story') {
      G.cam.zoom = clamp(G.cam.zoom * (e.deltaY < 0 ? 1.1 : 0.91), 0.55, 1.7);
    }
  }, { passive: false });
  // Dotyk: lewa połowa = joystick ruchu / malowanie w free, stuknięcie = interakcja
  let touchStart = null;
  cv.addEventListener('touchstart', e => {
    AudioEngine.init();
    const t = e.touches[0], r = cv.getBoundingClientRect();
    touchStart = { x: t.clientX - r.left, y: t.clientY - r.top, time: performance.now(), touches: e.touches.length };
    if (e.touches.length === 2 && G.mode === 'story') {
      G.activeChar = G.activeChar === 'piotrek' ? 'marcin' : 'piotrek'; updateHUD();
    }
    if (G.mode === 'free' && G.free && e.touches.length === 1) {
      const cp = freeCellAtScreen(touchStart.x, touchStart.y);
      G.free.painting = true; G.free.lastCell = key2(cp.x, cp.y);
      applyFreeTool(cp);
    }
    e.preventDefault();
  }, { passive: false });
  cv.addEventListener('touchmove', e => {
    const t = e.touches[0], r = cv.getBoundingClientRect();
    const x = t.clientX - r.left, y = t.clientY - r.top;
    if (G.mode === 'story' && touchStart) {
      const dx = x - touchStart.x, dy = y - touchStart.y;
      const len = Math.hypot(dx, dy);
      G.touchMove = len > 14 ? { x: dx / len, y: dy / len } : null;
    } else if (G.mode === 'free' && G.free && G.free.painting) {
      const cp = freeCellAtScreen(x, y), ck = key2(cp.x, cp.y);
      if (ck !== G.free.lastCell) { G.free.lastCell = ck; applyFreeTool(cp); }
    }
    e.preventDefault();
  }, { passive: false });
  cv.addEventListener('touchend', e => {
    if (G.mode === 'story' && touchStart && performance.now() - touchStart.time < 260 && !G.touchMove) doInteract();
    G.touchMove = null; touchStart = null;
    if (G.free) { G.free.painting = false; G.free.lastCell = null; }
    e.preventDefault();
  }, { passive: false });
  const importFile = $('importFile');
  if (importFile) importFile.addEventListener('change', () => {
    const file = importFile.files && importFile.files[0];
    if (!file) return;
    file.text().then(text => {
      const layout = deserializeLayout(text);
      if (layout && G.free) {
        G.free.layout = layout; G.free.trains = [];
        saveFreeAutosave();
        toast('⬆ Zaimportowano układ: ' + layout.name + ' (' + Object.keys(layout.cells).length + ' komórek).');
      } else toast('⚠️ Nie udało się wczytać pliku — to nie jest układ Przystanku Leśna.');
      importFile.value = '';
    });
  });
  window.addEventListener('beforeunload', () => { if (G.mode === 'story') saveStory(false); if (G.free) saveFreeAutosave(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && G.mode === 'story') saveStory(false); });
}

/* ============================ PĘTLA GŁÓWNA I START ============================ */
function resize() {
  const cv = G.canvas; if (!cv) return;
  G.dpr = Math.min(2, window.devicePixelRatio || 1);
  G.W = window.innerWidth; G.H = window.innerHeight;
  cv.width = Math.floor(G.W * G.dpr); cv.height = Math.floor(G.H * G.dpr);
  cv.style.width = G.W + 'px'; cv.style.height = G.H + 'px';
  G.ctx.setTransform(G.dpr, 0, 0, G.dpr, 0, 0);
}
function frame(ts) {
  requestAnimationFrame(frame);
  if (!G.lastTs) G.lastTs = ts;
  let dt = (ts - G.lastTs) / 1000;
  G.lastTs = ts;
  if (dt > 0.1) dt = 0.1; // bez skoków po przełączeniu karty
  if (dt <= 0) return;
  G.time += dt;
  // Jakość adaptacyjna: FPS -> skala cząsteczek
  G.fps = lerp(G.fps, 1 / dt, 0.04);
  if (G.quality === 'niska') G.particleScale = 0.35;
  else if (G.quality === 'wysoka') G.particleScale = 1;
  else G.particleScale = G.fps > 52 ? 1 : G.fps > 38 ? 0.65 : 0.35;
  updateParticles(dt);
  if (G.mode === 'story' && G.S) { updateStory(dt); drawStory(); }
  else if (G.mode === 'free' && G.free) { updateFree(dt); drawFree(); }
  else drawTitleBackdrop();
}
function init() {
  G.canvas = $('gameCanvas');
  if (!G.canvas) return;
  G.ctx = G.canvas.getContext('2d');
  resize();
  window.addEventListener('resize', resize);
  applySettings();
  setupInput();
  loadAssets(() => { G.storyBgKey = ''; });
  $('btnStory').onclick = () => {
    AudioEngine.init();
    const save = loadStorySave();
    if (save && !save.finished && save.day > 1) {
      showModal('Nowa gra?', '<p>Masz zapis z dnia ' + save.day + '. Nowa gra go nadpisze. Kontynuować?</p>',
        [{ label: 'Tak, od nowa', fn: () => startStory(true) }, { label: 'Anuluj' }]);
    } else startStory(true);
  };
  $('btnContinue').onclick = () => {
    AudioEngine.init();
    const save = loadStorySave();
    if (save) { G.S = save; startStory(false); toast('▶ Wczytano dzień ' + save.day + '/30.'); }
  };
  $('btnFree').onclick = () => startFree();
  $('btnHelp').onclick = () => { AudioEngine.init(); openPanel('help'); };
  $('btnSettings').onclick = () => { AudioEngine.init(); openPanel('settings'); };
  $('panelClose').onclick = () => closePanel();
  $('btnMute').onclick = () => { G.settings.muted = !G.settings.muted; applySettings(); saveSettings(); };
  $('btnMenu').onclick = () => { if (G.mode === 'story') saveStory(true); toTitle(); };
  if ('ontouchstart' in window) $('touchHint').classList.remove('hidden');
  setTimeout(() => { const th = $('touchHint'); if (th) th.classList.add('hidden'); }, 9000);
  refreshTitle();
  // Muzyka startuje po pierwszej interakcji (wymóg przeglądarek)
  const kick = () => { AudioEngine.init(); AudioEngine.startMusic(G.mode === 'free' ? 'free' : 'evening'); window.removeEventListener('pointerdown', kick); };
  window.addEventListener('pointerdown', kick);
  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline opcjonalny */ });
  }
  requestAnimationFrame(frame);
}
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
/* Eksport czystych funkcji dla harnessu Node (tests.js). W przeglądarce pomijany. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    clamp, lerp, mulberry32, hashSeed, fmtTime, seasonForDay, weatherForDay,
    adhesionFor, maxBrakeDecel, brakingDistance, brakeLevelForStop, trainPhysicsStep, TRAIN_TYPES,
    cellPorts, segmentLengthCells, segmentPoint, chooseExit, buildTrackGraph, findTrackPath,
    stopCells, advanceOnTrack, trackStatePoint, lookaheadStopDistance, oppositePort, isTrackCell,
    generateSchedule, createStoryState, buffetSales, inspectionScore, upgradeCost, UPGRADE_DEFS,
    serializeState, deserializeState, serializeLayout, deserializeLayout, demoLayout, key2
  };
}
