# Dynamische Skalierung – Webapplikation

Projekt: Dynamische Skalierung einer Cloud-Webapplikation (Autoscaling & Monitoring)
Team: Aline Gasser, Erina Osmani, Lara Strähl

## Inhalt

| Datei | Zweck |
|---|---|
| `index.html` | Webseite (HTML, CSS, JavaScript) |
| `server.js` | Backend (Node.js, keine Zusatzpakete): liefert die Seite aus und rechnet Fibonacci |
| `lasttest.js` | k6-Lasttest für die Live-Demo |
| `deploy/user-data.sh` | User Data für das Launch Template (Amazon Linux 2023) |
| `package.json` | `npm start` startet den Server |

## Lokal starten

Node.js 18 oder neuer installieren, dann im Terminal von VS Code:

```
node server.js
```

Im Browser `http://localhost:8080` öffnen. Die Seite läuft dann im **Live-Modus**: Sie rechnet auf dem Server, zeigt die echte CPU-Auslastung, und der Browser-Lastgenerator funktioniert.

Öffnet man die Seite ohne Backend (z. B. mit Live Server), läuft sie im **Browser-Modus**: Fibonacci wird im Browser gerechnet und das Autoscaling nur simuliert.

## Was die Webseite zeigt

- **Fibonacci-Labor:** Mehrere Berechnungen laufen parallel. Bei jedem Ergebnis steht, welche EC2-Instanz es berechnet hat.
- **Last erzeugen:** Ein Browser-Lastgenerator für kleine Demos. Zusätzlich zeigt eine Verteilung, wie der Load Balancer die Requests auf die Instanzen aufteilt.
- **Autoscaling in Aktion:** Live-Monitoring über `/api/stats` mit CPU pro Instanz, Requests/s, Verlauf der letzten 10 Minuten und Log. Neue Instanzen erscheinen automatisch, sobald der Load Balancer sie als gesund registriert hat.

## API

| Endpunkt | Antwort |
|---|---|
| `GET /api/health` | Health Check für den Load Balancer. Gibt beim Herunterfahren 503 zurück. |
| `GET /api/fib?n=35` | `{"n":35,"result":9227465,"ms":81,"instance":"i-..."}` (n zwischen 0 und 42) |
| `GET /api/stats` | `{"instance":"i-...","cpu":87,"rps":12.4,"active":2,"queued":5,...}` |

## Warum das Backend so gebaut ist

- **Worker-Threads:** Pro CPU-Kern rechnet ein eigener Thread. So wird die ganze Instanz ausgelastet, und der Haupt-Thread bleibt frei. Dadurch antwortet der Health Check auch bei 100 % CPU sofort. Ohne das würde der Load Balancer ausgelastete Instanzen als «unhealthy» markieren und die Auto Scaling Group würde sie ersetzen, statt neue dazuzunehmen.
- **Warteschlange mit Limit:** Ab 200 wartenden Requests pro Instanz antwortet der Server mit 503, statt immer langsamer zu werden. Das Limit lässt sich mit `MAX_QUEUE` ändern.
- **Keep-Alive-Timeout 65 s:** Das ist länger als das Idle-Timeout des ALB (60 s). Sonst entstehen sporadische 502-Fehler.
- **Sauberes Herunterfahren:** Bei Scale-in (SIGTERM) werden laufende Berechnungen noch beendet.

## Umgebungsvariablen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | 8080 | Port (auf EC2: 80) |
| `ASG_MIN` / `ASG_MAX` | 2 / 8 | Nur für die Anzeige, gleich wie in Terraform setzen |
| `SCALE_HIGH` / `SCALE_LOW` | 70 / 30 | Schwellen für die Anzeige, gleich wie die CloudWatch-Alarme setzen |
| `MAX_N` | 42 | Grösste erlaubte Fibonacci-Zahl |
| `MAX_QUEUE` | 200 | Maximale Warteschlange pro Instanz |
| `WORKERS` | Anzahl Kerne | Anzahl Rechen-Threads |

## Einstellungen in Terraform (wichtig für eine gute Demo)

**Target Group**
- Port 80, Health-Check-Pfad `/api/health`, Intervall 10 s, `healthy_threshold = 2`
- `deregistration_delay = 30`: Scale-in geht schneller

**Launch Template**
- `user_data` aus `deploy/user-data.sh`. Die App-Dateien liegen in einem S3-Bucket, die Instanz braucht deshalb ein Instance Profile mit `s3:GetObject`.
- `monitoring { enabled = true }`: CloudWatch-Werte jede Minute statt alle 5 Minuten
- Bei t2/t3-Instanzen `credit_specification { cpu_credits = "unlimited" }`. Sonst wird die CPU nach kurzer Zeit gedrosselt, und die Demo verhält sich unerwartet.

**Auto Scaling Group**
- `min_size = 2`, `max_size = 8`, Subnetze in mindestens 2 Availability Zones
- `health_check_type = "ELB"`, `health_check_grace_period = 120`

**Skalierungsregeln**
- Scale-out: CloudWatch-Alarm CPUUtilization (Average) ≥ 70 % während 2 × 60 s → +1 Instanz
- Scale-in: CloudWatch-Alarm CPUUtilization (Average) ≤ 30 % während 5 × 60 s → −1 Instanz
- Cooldown 120 s
- Einfachere Alternative: eine Target-Tracking-Policy mit Ziel 50 % CPU

## Live-Demo

1. Webseite über die DNS-Adresse des ALB öffnen und zum Bereich «Autoscaling in Aktion» scrollen.
2. Den Lasttest starten:
   ```
   k6 run -e ALB_URL=http://<alb-dns-name> lasttest.js
   ```
3. Nach etwa 2–4 Minuten geht der CloudWatch-Alarm los und neue Instanzen erscheinen auf der Webseite. Im Bereich «Last erzeugen» sieht man, wie sich die Requests auf mehr Instanzen verteilen.
4. Nach der Spitzenlast fällt die CPU wieder. Nach etwa 5–10 Minuten werden Instanzen beendet (Scale-in).

Ist die Last zu schwach oder zu stark, den Wert `-e PEAK=...` anpassen (Standard 120 virtuelle Benutzer) oder grössere Instanztypen wählen.
