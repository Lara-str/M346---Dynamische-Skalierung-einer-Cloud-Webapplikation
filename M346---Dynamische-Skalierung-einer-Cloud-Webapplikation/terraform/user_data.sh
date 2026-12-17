#!/bin/bash
set -e

# 1. System aktualisieren und benötigte Software installieren
apt-get update -y
apt-get install -y git curl

# 2. Node.js 22 installieren
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# 3. GitHub-Repository herunterladen
git clone https://github.com/Lara-str/M346---Dynamische-Skalierung-einer-Cloud-Webapplikation.git /app

# 4. In den Projektordner wechseln
cd /app

# 5. Webapplikation starten
nohup node server.js > /var/log/webapp.log 2>&1 &
