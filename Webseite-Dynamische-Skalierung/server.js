'use strict';
// 03.12.26 claude: Backend für "Dynamische Skalierung einer Cloud-Webapplikation".
// Liefert die Webseite aus und rechnet Fibonacci in Worker-Threads (ein Thread pro CPU-Kern).
// Der Haupt-Thread bleibt dadurch frei: /api/health und /api/stats antworten auch unter Volllast,
// sonst würde der Load Balancer ausgelastete Instanzen fälschlich als "unhealthy" markieren.
//
// Start:  node server.js            (Port 8080, lokal: http://localhost:8080)
//         PORT=80 node server.js    (auf EC2)
//
// Endpunkte:
//   GET /              -> Webseite (index.html)
//   GET /api/health    -> Health Check für den Load Balancer (+ Konfiguration für die Webseite)
//   GET /api/fib?n=35  -> Fibonacci-Berechnung (erzeugt CPU-Last)
//   GET /api/stats     -> Live-Werte dieser Instanz (CPU, Requests/s, Warteschlange)

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Worker } = require('worker_threads');

const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);

const PORT = num(process.env.PORT, 8080);
const MAX_N = num(process.env.MAX_N, 42);                 // höher würde ein Request zu lange blockieren
const WORKERS = num(process.env.WORKERS, os.cpus().length);
const MAX_QUEUE = num(process.env.MAX_QUEUE, 200);        // danach 503 statt endlos wachsender Antwortzeiten
// Werte für die Anzeige auf der Webseite – gleich wie in Terraform setzen
const CONFIG = {
  maxN: MAX_N,
  asgMin: num(process.env.ASG_MIN, 2),
  asgMax: num(process.env.ASG_MAX, 8),
  high: num(process.env.SCALE_HIGH, 70),
  low: num(process.env.SCALE_LOW, 30),
};

/* ---------- EC2-Metadaten (IMDSv2) ---------- */
const meta = { instance: os.hostname(), az: null, instanceType: null };
(async () => {
  try {
    const t = await fetch('http://169.254.169.254/latest/api/token', {
      method: 'PUT',
      headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '21600' },
      signal: AbortSignal.timeout(1000),
    });
    if (!t.ok) return;
    const token = await t.text();
    const get = async p => {
      const r = await fetch('http://169.254.169.254/latest/meta-data/' + p, {
        headers: { 'X-aws-ec2-metadata-token': token },
        signal: AbortSignal.timeout(1000),
      });
      if (!r.ok) throw new Error(String(r.status));
      return r.text();
    };
    meta.instance = await get('instance-id');
    meta.az = await get('placement/availability-zone').catch(() => null);
    meta.instanceType = await get('instance-type').catch(() => null);
    console.log(`EC2-Instanz ${meta.instance} (${meta.instanceType}, ${meta.az})`);
  } catch (e) { /* nicht auf EC2: Hostname bleibt */ }
})();

/* ---------- Worker-Pool ---------- */
const WORKER_SRC = `
const { parentPort } = require('worker_threads');
const fib = n => (n < 2 ? n : fib(n - 1) + fib(n - 2)); // bewusst rekursiv -> echte CPU-Last
parentPort.on('message', n => {
  const t = performance.now();
  const result = fib(n);
  parentPort.postMessage({ result, ms: performance.now() - t });
});`;

const pool = [];
const queue = [];
let draining = false;

function startWorker() {
  const w = new Worker(WORKER_SRC, { eval: true });
  w.job = null;
  w.on('message', m => { const j = w.job; w.job = null; if (j) j.resolve(m); dispatch(); });
  w.on('error', e => { const j = w.job; w.job = null; if (j) j.reject(e); });
  w.on('exit', () => {
    const i = pool.indexOf(w);
    if (i >= 0) pool.splice(i, 1);
    if (!draining) { pool.push(startWorker()); dispatch(); }
  });
  return w;
}
for (let i = 0; i < WORKERS; i++) pool.push(startWorker());

function dispatch() {
  for (const w of pool) {
    if (!queue.length) return;
    if (!w.job) { w.job = queue.shift(); w.postMessage(w.job.n); }
  }
}
const runFib = n => new Promise((resolve, reject) => { queue.push({ n, resolve, reject }); dispatch(); });

/* ---------- Messwerte ---------- */
let served = 0, rejected = 0, doneThisSec = 0, cpuPct = 0;
const rpsHist = [];
const startedAt = Date.now();
const cpuTimes = () => {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  return { idle, total };
};
let lastCpu = cpuTimes();
setInterval(() => {
  const c = cpuTimes(), dt = c.total - lastCpu.total, di = c.idle - lastCpu.idle;
  cpuPct = dt > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - di / dt)))) : 0;
  lastCpu = c;
  rpsHist.push(doneThisSec); doneThisSec = 0;
  if (rpsHist.length > 5) rpsHist.shift();
}, 1000).unref();

const stats = () => ({
  instance: meta.instance,
  az: meta.az,
  instanceType: meta.instanceType,
  cpu: cpuPct,
  rps: Math.round((rpsHist.reduce((s, v) => s + v, 0) / Math.max(1, rpsHist.length)) * 10) / 10,
  workers: pool.length,
  active: pool.filter(w => w.job).length,
  queued: queue.length,
  served,
  rejected,
  uptime: Math.round((Date.now() - startedAt) / 1000),
  draining,
});

/* ---------- HTTP-Server ---------- */
const INDEX = path.join(__dirname, 'index.html');

function json(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Nur GET erlaubt' });

  if (p === '/api/health') {
    // Beim Herunterfahren 503 -> der Load Balancer schickt keine neuen Requests mehr
    if (draining) return json(res, 503, { status: 'draining', instance: meta.instance });
    return json(res, 200, { status: 'ok', instance: meta.instance, ...CONFIG });
  }

  if (p === '/api/stats') return json(res, 200, stats());

  if (p === '/api/fib') {
    if (draining) return json(res, 503, { error: 'Instanz fährt herunter', instance: meta.instance });
    const n = Number(url.searchParams.get('n'));
    if (!Number.isInteger(n) || n < 0 || n > MAX_N) {
      return json(res, 400, { error: `n muss eine ganze Zahl zwischen 0 und ${MAX_N} sein`, instance: meta.instance });
    }
    if (queue.length >= MAX_QUEUE) {
      rejected++;
      return json(res, 503, { error: 'Instanz ausgelastet', instance: meta.instance }, { 'Retry-After': '1' });
    }
    try {
      const r = await runFib(n);
      served++; doneThisSec++;
      return json(res, 200, { n, result: r.result, ms: Math.round(r.ms), instance: meta.instance, az: meta.az });
    } catch (e) {
      return json(res, 500, { error: 'Berechnung fehlgeschlagen', instance: meta.instance });
    }
  }

  if (p === '/' || p === '/index.html') {
    fs.readFile(INDEX, (err, data) => {
      if (err) return json(res, 500, { error: 'index.html fehlt' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }

  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  json(res, 404, { error: 'Nicht gefunden' });
});

// Länger als das Idle-Timeout des ALB (Standard 60 s), sonst gibt es sporadisch 502-Fehler
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, () => {
  console.log(`Server läuft auf Port ${PORT} mit ${WORKERS} Worker-Threads (max. n=${MAX_N}, Warteschlange ${MAX_QUEUE})`);
});

/* ---------- Sauber herunterfahren (Scale-in) ---------- */
function shutdown(sig) {
  if (draining) return;
  draining = true;
  console.log(`${sig} erhalten – laufende Berechnungen werden noch beendet`);
  server.close(() => Promise.all(pool.map(w => w.terminate())).then(() => process.exit(0)));
  if (server.closeIdleConnections) server.closeIdleConnections();
  setTimeout(() => process.exit(0), 25000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
