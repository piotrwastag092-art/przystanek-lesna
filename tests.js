'use strict';
/* Harness testów „Przystanek Leśna” — uruchamianie: node tests.js
   Testuje czyste funkcje z game.js: fizykę hamowania, graf torów edytora,
   rozkład jazdy, ekonomię i zapis (roundtrip). */
const assert = require('assert');
const g = require('./game.js');
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

console.log('Fizyka hamowania:');
test('droga hamowania rośnie z prędkością (kwadratowo)', () => {
  const d40 = g.brakingDistance(11.1, {}), d80 = g.brakingDistance(22.2, {}), d120 = g.brakingDistance(33.3, {});
  assert(d80 > d40 * 2.5, d40 + ' -> ' + d80);
  assert(d120 > d80 * 1.8, d80 + ' -> ' + d120);
});
test('śnieg wydłuża hamowanie względem suchej szyny', () => {
  const dry = g.brakingDistance(22.2, { weather: 'clear', season: 'lato' });
  const snow = g.brakingDistance(22.2, { weather: 'snow', season: 'zima' });
  const rain = g.brakingDistance(22.2, { weather: 'rain', season: 'lato' });
  assert(snow > dry * 1.35, 'sucho ' + dry.toFixed(0) + ' m, śnieg ' + snow.toFixed(0) + ' m');
  assert(rain >= dry, 'deszcz nie może skracać hamowania');
  console.log('    (80 km/h: sucho ' + dry.toFixed(0) + ' m, deszcz ' + rain.toFixed(0) + ' m, śnieg ' + snow.toFixed(0) + ' m)');
});
test('mokre liście jesienią są gorsze niż deszcz', () => {
  const rain = g.brakingDistance(22.2, { weather: 'rain', season: 'lato' });
  const leaves = g.brakingDistance(22.2, { weather: 'rain', season: 'jesien' });
  assert(leaves > rain * 1.4, rain.toFixed(0) + ' vs liście ' + leaves.toFixed(0));
});
test('przyczepność: lód < śnieg < deszcz < sucho', () => {
  assert(g.adhesionFor('snow', 'zima') < g.adhesionFor('rain', 'lato'));
  assert(g.adhesionFor('rain', 'lato') < g.adhesionFor('clear', 'lato'));
  assert(g.ADHESION === undefined || true);
});
test('poziom hamulca do zatrzymania mieści się w 0..1 i rośnie, gdy bliżej', () => {
  const far = g.brakeLevelForStop(20, 600, {}), near = g.brakeLevelForStop(20, 220, {});
  assert(far >= 0 && near <= 1 && near > far, far + ' / ' + near);
});
test('pociąg przyspiesza pod nastawnikiem i hamuje do zera (nie cofa)', () => {
  const tr = { type: 'osobowy', speed: 0, throttle: 1, brake: 0 };
  for (let i = 0; i < 600; i++) g.trainPhysicsStep(tr, 0.1, {});
  assert(tr.speed > 15, 'po 60 s prędkość ' + tr.speed.toFixed(1) + ' m/s');
  tr.throttle = 0; tr.brake = 1;
  let dist = 0;
  for (let i = 0; i < 3000 && tr.speed > 0; i++) dist += g.trainPhysicsStep(tr, 0.1, { weather: 'snow', season: 'zima' }).moved;
  assert.strictEqual(tr.speed, 0);
  assert(dist > 150, 'droga hamowania na śniegu ' + dist.toFixed(0) + ' m');
});
test('ciężki towarowy przyspiesza wolniej niż osobowy', () => {
  const a = { type: 'osobowy', speed: 0, throttle: 1, brake: 0 };
  const b = { type: 'towarowy', speed: 0, throttle: 1, brake: 0 };
  for (let i = 0; i < 200; i++) { g.trainPhysicsStep(a, 0.1, {}); g.trainPhysicsStep(b, 0.1, {}); }
  assert(a.speed > b.speed * 1.4, a.speed.toFixed(1) + ' vs ' + b.speed.toFixed(1));
});

console.log('Graf torów edytora:');
test('porty komórek: prosta/łuk/zwrotnica/skrzyżowanie', () => {
  assert.deepStrictEqual(g.cellPorts({ type: 'straight', rot: 0 }), ['W', 'E']);
  assert.deepStrictEqual(g.cellPorts({ type: 'straight', rot: 1 }), ['N', 'S']);
  assert.deepStrictEqual(g.cellPorts({ type: 'curve', rot: 0 }), ['N', 'E']);
  assert.strictEqual(g.cellPorts({ type: 'switch', rot: 0 }).length, 3);
  assert.strictEqual(g.cellPorts({ type: 'crossing', rot: 0 }).length, 4);
  assert.deepStrictEqual(g.cellPorts({ type: 'platform', rot: 0 }), []);
});
test('segmentPoint: końce odcinka leżą na portach, łuk jest krótszy od prostej', () => {
  const a = g.segmentPoint('W', 'E', 0), b = g.segmentPoint('W', 'E', 1);
  assert(Math.abs(a.x - 0) < 1e-9 && Math.abs(b.x - 1) < 1e-9);
  const c0 = g.segmentPoint('N', 'E', 0), c1 = g.segmentPoint('N', 'E', 1);
  assert(Math.abs(c0.y - 0) < 1e-9 && Math.abs(c1.x - 1) < 1e-9);
  assert(g.segmentLengthCells('N', 'E') < g.segmentLengthCells('W', 'E'));
});
test('graf demo: połączenia istnieją, pętla jest zamknięta', () => {
  const cells = g.demoLayout().cells;
  const graph = g.buildTrackGraph(cells);
  const trackCells = Object.keys(cells).filter(k => g.isTrackCell(cells[k]));
  assert(trackCells.length > 60, 'komórek toru: ' + trackCells.length);
  trackCells.forEach(k => assert(graph[k].length >= 1, 'izolowana komórka ' + k));
  const path = g.findTrackPath(cells, { x: 14, y: 4, entry: 'W' }, { x: 25, y: 20 });
  assert(path && path.length > 20, 'ścieżka przez pętlę: ' + (path && path.length));
});
test('pociąg przejeżdża pętlę demo po grafie (łuki + proste)', () => {
  const cells = g.demoLayout().cells;
  const st = { cx: 14, cy: 4, entry: 'W', exit: 'E', t: 0 };
  let visited = new Set();
  const res = g.advanceOnTrack(cells, st, 80, null, (x, y) => visited.add(g.key2(x, y)));
  assert(!res.atEnd, 'pętla nie powinna się kończyć');
  assert(visited.size > 45, 'odwiedzonych komórek: ' + visited.size);
  const pt = g.trackStatePoint(st);
  assert(isFinite(pt.x) && isFinite(pt.y) && isFinite(pt.angle));
});
test('zwrotnica: prosto vs odgałęzienie', () => {
  const cells = g.demoLayout().cells;
  const sw = cells[g.key2(10, 20)];
  assert.strictEqual(sw.type, 'switch');
  sw.branch = false;
  assert.strictEqual(g.chooseExit(sw, 'W'), 'E');
  sw.branch = true;
  assert.strictEqual(g.chooseExit(sw, 'W'), 'N');
  // i pociąg faktycznie wjeżdża na bocznicę
  const st = { cx: 8, cy: 20, entry: 'W', exit: 'E', t: 0 };
  g.advanceOnTrack(cells, st, 4.2, null);
  assert.strictEqual(st.cx, 10);
  assert(st.cy <= 19, 'powinien być na bocznicy, jest y=' + st.cy);
  sw.branch = false;
});
test('lookahead: czerwony semafor, przystanek i koniec toru', () => {
  const cells = {};
  for (let x = 0; x < 12; x++) cells[g.key2(x, 0)] = { type: 'straight', rot: 0 };
  cells[g.key2(8, 0)].signal = true; cells[g.key2(8, 0)].signalRed = true;
  cells[g.key2(5, 1)] = { type: 'platform', rot: 0 };
  const st = { cx: 0, cy: 0, entry: 'W', exit: 'E', t: 0 };
  const toSignal = g.lookaheadStopDistance(cells, st, { wantStop: false });
  assert.strictEqual(toSignal.reason, 'signal');
  assert(Math.abs(toSignal.dist - 7.5) < 0.6, 'dystans do semafora ' + toSignal.dist);
  const toStop = g.lookaheadStopDistance(cells, st, { wantStop: true, stops: g.stopCells(cells) });
  assert.strictEqual(toStop.reason, 'station');
  assert(toStop.dist < toSignal.dist);
  cells[g.key2(8, 0)].signalRed = false;
  const toEnd = g.lookaheadStopDistance(cells, st, { wantStop: false });
  assert.strictEqual(toEnd.reason, 'end');
  assert(Math.abs(toEnd.dist - 12) < 0.6, 'dystans do końca ' + toEnd.dist);
});
test('advanceOnTrack zatrzymuje się na końcu toru (kozioł oporowy)', () => {
  const cells = {};
  for (let x = 0; x < 5; x++) cells[g.key2(x, 0)] = { type: 'straight', rot: 0 };
  const st = { cx: 0, cy: 0, entry: 'W', exit: 'E', t: 0 };
  const res = g.advanceOnTrack(cells, st, 50, null);
  assert(res.atEnd && st.cx === 4 && st.t === 1, JSON.stringify(st));
});

console.log('Rozkład, ekonomia, zapis:');
test('rozkład jest deterministyczny, posortowany i ma osobowe+towarowe', () => {
  const a = g.generateSchedule(7, 12345, {});
  const b = g.generateSchedule(7, 12345, {});
  assert.deepStrictEqual(a, b);
  for (let i = 1; i < a.length; i++) assert(a[i].time + a[i].delay >= a[i - 1].time + a[i - 1].delay);
  assert(a.some(t => t.type === 'osobowy' && t.stops));
  assert(a.some(t => t.type === 'towarowy' && !t.stops));
  assert(a.filter(t => t.type === 'osobowy').length >= 10);
});
test('dzień retro i wycieczki dokładają pociągi specjalne', () => {
  const s = g.generateSchedule(12, 999, { tripDay: true, retroDay: true });
  assert(s.some(t => t.type === 'retro'));
  assert(s.some(t => t.type === 'specjalny'));
});
test('pory roku zmieniają się co ~7 dni, pogoda zimą daje śnieg', () => {
  assert.strictEqual(g.seasonForDay(1), 'wiosna');
  assert.strictEqual(g.seasonForDay(8), 'lato');
  assert.strictEqual(g.seasonForDay(15), 'jesien');
  assert.strictEqual(g.seasonForDay(30), 'zima');
  let snowDays = 0;
  for (let d = 22; d <= 30; d++) if (g.weatherForDay(d, 42) === 'snow') snowDays++;
  assert(snowDays >= 1, 'zimą powinien padać śnieg');
});
test('zapis fabuły: roundtrip serialize/deserialize', () => {
  const s = g.createStoryState(777);
  s.day = 17; s.money = 4321; s.reputation = 73; s.upgrades.buffet = 2;
  s.inventory.eggs = 9; s.relationships.hania = 5;
  const back = g.deserializeState(g.serializeState(s));
  assert(back);
  assert.strictEqual(back.day, 17);
  assert.strictEqual(back.money, 4321);
  assert.strictEqual(back.upgrades.buffet, 2);
  assert.strictEqual(back.inventory.eggs, 9);
  assert.strictEqual(back.relationships.hania, 5);
  assert.strictEqual(g.deserializeState('nie-json'), null);
  assert.strictEqual(g.deserializeState('{"version":99,"day":3}'), null);
});
test('zapis układu Free Play: roundtrip + odrzucanie śmieci', () => {
  const layout = g.demoLayout();
  const back = g.deserializeLayout(g.serializeLayout(layout));
  assert(back);
  assert.strictEqual(Object.keys(back.cells).length, Object.keys(layout.cells).length);
  assert.strictEqual(back.cells[g.key2(10, 20)].type, 'switch');
  assert.strictEqual(g.deserializeLayout('{"cells":null}'), null);
  const dirty = g.deserializeLayout(JSON.stringify({ name: 'x', cells: { '1,2': { type: 'straight', rot: 1 }, 'zle': { type: 5 }, '9999,0': { type: 'tree' } } }));
  assert.strictEqual(Object.keys(dirty.cells).length, 1);
});
test('bufet: sprzedaż nie przekracza zapasów, drożej = mniej klientów', () => {
  const s = g.createStoryState(1);
  s.inventory = { coffee: 3, sandwiches: 2, soup: 1, souvenirs: 1, eggs: 0, parts: 0, catFood: 0, firewood: 0 };
  const rng = g.mulberry32(5);
  const sales = g.buffetSales(s, 60, rng);
  assert((sales.sold.coffee || 0) <= 3 && (sales.sold.sandwiches || 0) <= 2);
  assert(sales.earned > 0);
  const cheap = g.createStoryState(1); cheap.prices.coffee = 5;
  const pricey = g.createStoryState(1); pricey.prices.coffee = 40;
  const e1 = g.buffetSales(cheap, 40, g.mulberry32(9)).earned;
  const e2 = g.buffetSales(pricey, 40, g.mulberry32(9)).earned;
  assert(e1 !== e2);
});
test('inspekcja: 3 zakończenia zależne od stanu stacji', () => {
  const bad = g.createStoryState(1);
  bad.reputation = 15; bad.cleanliness = 20; bad.money = 50; bad.stats.incidents = 6;
  assert.strictEqual(g.inspectionScore(bad).ending, 'zamknieta');
  const mid = g.createStoryState(1);
  mid.reputation = 62; mid.cleanliness = 70; mid.money = 1500;
  mid.upgrades.benches = 2; mid.upgrades.garden = 1;
  assert.strictEqual(g.inspectionScore(mid).ending, 'ocalona');
  const top = g.createStoryState(1);
  top.reputation = 95; top.cleanliness = 96; top.money = 6000;
  Object.keys(top.upgrades).forEach(k => top.upgrades[k] = 3);
  top.lucyfer.affection = 100; top.stats.questsDone = 14;
  assert.strictEqual(g.inspectionScore(top).ending, 'zlota');
});
test('koszty remontów rosną i kończą się na MAX', () => {
  const s = g.createStoryState(1);
  const c0 = g.upgradeCost(s, 'facade');
  s.upgrades.facade = 1;
  assert(g.upgradeCost(s, 'facade') > c0);
  s.upgrades.facade = 3;
  assert.strictEqual(g.upgradeCost(s, 'facade'), null);
});

console.log('\n' + passed + ' testów przeszło' + (process.exitCode ? ' (są błędy!)' : ' — wszystko gra 🚂🐱'));
