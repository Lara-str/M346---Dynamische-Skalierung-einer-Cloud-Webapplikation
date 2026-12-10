// 03.12.26 claude: k6-Lasttest für die Live-Demo des Autoscalings.
//
// Start:  k6 run -e ALB_URL=http://<dein-alb>.eu-central-1.elb.amazonaws.com lasttest.js
// Stärker/schwächer:  -e PEAK=200   (Anzahl virtuelle Benutzer bei Spitzenlast, Standard 120)
//
// Ablauf (ca. 22 min): Last aufbauen -> Spitzenlast halten (Scale-out) -> Last abbauen (Scale-in).
// CloudWatch misst im 1-Minuten-Takt, darum sind die Phasen bewusst mehrere Minuten lang.
import http from 'k6/http';
import { check, sleep } from 'k6';

const ALB = __ENV.ALB_URL;
const PEAK = Number(__ENV.PEAK || 120);

export const options = {
  stages: [
    { duration: '2m', target: Math.round(PEAK / 4) }, // Aufwärmen
    { duration: '3m', target: PEAK },                 // Ramp-up -> CPU > Schwelle
    { duration: '7m', target: PEAK },                 // Spitzenlast halten -> Scale-out sichtbar
    { duration: '2m', target: 5 },                    // Ramp-down
    { duration: '8m', target: 5 },                    // Ruhe -> Scale-in sichtbar
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],                   // weniger als 5 % Fehler
  },
};

export function setup() {
  if (!ALB) throw new Error('ALB_URL fehlt: k6 run -e ALB_URL=http://... lasttest.js');
  const r = http.get(`${ALB}/api/health`);
  if (r.status !== 200) throw new Error(`Health Check fehlgeschlagen: HTTP ${r.status}`);
}

export default function () {
  const n = 30 + Math.floor(Math.random() * 7); // Zielzahl 30–36, wie auf der Webseite
  const res = http.get(`${ALB}/api/fib?n=${n}`, { timeout: '30s', tags: { name: 'fib' } });
  check(res, {
    'Status 200': (r) => r.status === 200,
    'Ergebnis vorhanden': (r) => r.status === 200 && r.json('result') !== undefined,
  });
  sleep(0.5);
}
