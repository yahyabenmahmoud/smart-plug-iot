import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import Database from 'better-sqlite3';
import mqtt from 'mqtt';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PORT = Number(env.PORT) || 3000;
const TOPIC = env.MQTT_TOPIC || 'smartplug/1';
const TARIF = Number(env.TARIF) || 0.25;

// Seuils de détection (couche traitement - slide 7.2)
const LIMITS = { vMin: 200, vMax: 250, iMax: 10, tMax: 60, pMax: 2300 };
const AUTO_PROTECT = ['courant', 'temperature']; // coupe le relais

// ---------- Base de données ----------
fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
const db = new Database(path.join(__dirname, 'data', 'smartplug.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS measures(ts INTEGER PRIMARY KEY, v REAL, i REAL, p REAL, e REAL, temp REAL);
CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, type TEXT, level TEXT, message TEXT, value REAL);`);
const insM = db.prepare('INSERT OR REPLACE INTO measures VALUES (?,?,?,?,?,?)');
const insA = db.prepare('INSERT INTO alerts(ts,type,level,message,value) VALUES (?,?,?,?,?)');

// ---------- État ----------
const lastRow = db.prepare('SELECT e FROM measures ORDER BY ts DESC LIMIT 1').get();
const state = { relay: true, last: null, energy: lastRow?.e || 0, force: null, source: 'simulation' };
const cooldown = {};

// ---------- Traitement ----------
function detect(m) {
  const found = [];
  if (m.v < LIMITS.vMin || m.v > LIMITS.vMax)
    found.push(['tension', 'warning', `Tension hors limites : ${m.v.toFixed(1)} V`, m.v]);
  if (m.i > LIMITS.iMax)
    found.push(['courant', 'danger', `Surintensité : ${m.i.toFixed(2)} A (seuil ${LIMITS.iMax} A)`, m.i]);
  if (m.temp > LIMITS.tMax)
    found.push(['temperature', 'danger', `Surchauffe : ${m.temp.toFixed(1)} °C (seuil ${LIMITS.tMax} °C)`, m.temp]);
  if (m.p > LIMITS.pMax)
    found.push(['puissance', 'warning', `Consommation inhabituelle : ${Math.round(m.p)} W`, m.p]);
  return found;
}

function ingest(raw) {
  const now = Date.now();
  const m = { ts: now, v: +raw.v, i: +raw.i, p: +raw.p, e: +raw.e, temp: Number(raw.t ?? raw.temp) };
  if ([m.v, m.i, m.p, m.e, m.temp].some(Number.isNaN)) return;
  state.last = m; state.energy = m.e;
  insM.run(m.ts, m.v, m.i, m.p, m.e, m.temp);
  broadcast({ type: 'measure', data: { ...m, relay: state.relay } });

  for (const [type, level, message, value] of detect(m)) {
    if (now - (cooldown[type] || 0) < 30000) continue;
    cooldown[type] = now;
    const a = { ts: now, type, level, message, value };
    a.id = insA.run(now, type, level, message, value).lastInsertRowid;
    broadcast({ type: 'alert', data: a });
    if (AUTO_PROTECT.includes(type) && state.relay) {
      setRelay(false, 'mise en sécurité automatique');
      state.force = null;
    }
  }
}

function setRelay(on, reason = 'commande utilisateur') {
  state.relay = on;
  if (mqttClient?.connected) mqttClient.publish(`${TOPIC}/cmd`, on ? 'ON' : 'OFF');
  broadcast({ type: 'relay', data: { on, reason, ts: Date.now() } });
}

// ---------- Source de données : MQTT réel ou simulateur ----------
let mqttClient = null;
if (env.MQTT_URL) {
  state.source = 'mqtt';
  mqttClient = mqtt.connect(env.MQTT_URL);
  mqttClient.on('connect', () => { console.log('MQTT connecté'); mqttClient.subscribe(`${TOPIC}/telemetry`); });
  mqttClient.on('message', (_, buf) => { try { ingest(JSON.parse(buf.toString())); } catch {} });
  mqttClient.on('error', e => console.error('MQTT :', e.message));
} else {
  let temp = 38, e = state.energy;
  setInterval(() => {
    const f = state.force;
    let v = 230 + (Math.random() - .5) * 4;
    let p = 140 + Math.sin(Date.now() / 20000) * 60 + (Math.random() - .5) * 15;
    if (f === 'tension') v = 262;
    if (f === 'courant') p = 2600;
    if (f === 'inhabituelle') p = 2400;
    if (!state.relay) p = 0;
    const i = p / v;
    temp += ((f === 'temperature' ? 75 : 36 + p / 60) - temp) * 0.08;
    e += p / 3.6e6;
    ingest({ v, i, p, e, t: temp });
  }, 1000);
}

// ---------- API HTTP ----------
const app = express();
app.use(express.json());
if (env.AUTH_USER) {
  app.use((req, res, next) => {
    const [u, p] = Buffer.from((req.headers.authorization || '').slice(6), 'base64').toString().split(':');
    if (u === env.AUTH_USER && p === env.AUTH_PASS) return next();
    res.set('WWW-Authenticate', 'Basic realm="Smart Plug"').status(401).send('Authentification requise');
  });
}
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (_, res) => {
  const midnight = new Date().setHours(0, 0, 0, 0);
  const first = db.prepare('SELECT e FROM measures WHERE ts >= ? ORDER BY ts LIMIT 1').get(midnight);
  const today = first ? Math.max(0, state.energy - first.e) : 0;
  const recent = db.prepare('SELECT * FROM measures ORDER BY ts DESC LIMIT 60').all().reverse();
  res.json({ relay: state.relay, source: state.source, limits: LIMITS, tarif: TARIF,
    last: state.last, todayKwh: today, recent });
});

const RANGES = { '1h': [3600e3, 30e3], '24h': [86400e3, 600e3], '7d': [604800e3, 3600e3] };
app.get('/api/history', (req, res) => {
  const [span, bucket] = RANGES[req.query.range] || RANGES['1h'];
  const rows = db.prepare(`SELECT (ts/?)*? AS t, AVG(v) v, AVG(i) i, AVG(p) p, AVG(temp) temp
    FROM measures WHERE ts >= ? GROUP BY t ORDER BY t`).all(bucket, bucket, Date.now() - span);
  res.json(rows);
});

app.get('/api/alerts', (_, res) =>
  res.json(db.prepare('SELECT * FROM alerts ORDER BY ts DESC LIMIT 50').all()));

app.post('/api/relay', (req, res) => {
  if (typeof req.body.on !== 'boolean') return res.status(400).json({ error: '"on" booléen requis' });
  setRelay(req.body.on);
  res.json({ relay: state.relay });
});

// Déclenche une anomalie (mode simulation uniquement) pour tester les alertes
app.post('/api/simulate', (req, res) => {
  if (state.source !== 'simulation') return res.status(400).json({ error: 'Disponible en mode simulation' });
  const t = req.body.type;
  state.force = ['tension', 'courant', 'temperature', 'inhabituelle'].includes(t) ? t : null;
  if (state.force && !state.relay) setRelay(true, 'test');
  if (state.force) setTimeout(() => { state.force = null; }, 8000);
  res.json({ force: state.force });
});

// Purge > 30 jours
setInterval(() => {
  const lim = Date.now() - 30 * 86400e3;
  db.prepare('DELETE FROM measures WHERE ts < ?').run(lim);
  db.prepare('DELETE FROM alerts WHERE ts < ?').run(lim);
}, 3600e3);

// ---------- WebSocket (temps réel) ----------
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
function broadcast(msg) {
  const s = JSON.stringify(msg);
  wss.clients.forEach(c => c.readyState === 1 && c.send(s));
}

server.listen(PORT, () => console.log(`Smart Plug App → http://localhost:${PORT}  (source : ${state.source})`));
