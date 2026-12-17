#!/bin/bash
# 03.12.26 claude: User Data für das Launch Template (Amazon Linux 2023).
# Installiert Node.js, holt die App aus S3 und startet sie als Dienst auf Port 80.
#
# In Terraform:
#   user_data = base64encode(templatefile("deploy/user-data.sh", {
#     app_bucket = aws_s3_bucket.app.bucket
#     asg_min    = 2
#     asg_max    = 8
#   }))
# Die Instanz braucht ein Instance Profile mit s3:GetObject auf den Bucket.
# Hinweis: Weil Terraform diese Datei als Template liest, stehen Bash-Variablen hier ohne geschweifte Klammern.
set -euxo pipefail

dnf install -y nodejs

mkdir -p /opt/scalelab
aws s3 cp "s3://${app_bucket}/server.js" /opt/scalelab/server.js
aws s3 cp "s3://${app_bucket}/index.html" /opt/scalelab/index.html

# Alternative ohne S3 (öffentliches Git-Repo):
# dnf install -y git && git clone https://github.com/<team>/<repo>.git /opt/scalelab

useradd --system --no-create-home scalelab || true

cat > /etc/systemd/system/scalelab.service <<EOF
[Unit]
Description=ScaleLab Fibonacci-Webapplikation
After=network-online.target
Wants=network-online.target

[Service]
User=scalelab
WorkingDirectory=/opt/scalelab
ExecStart=/usr/bin/node /opt/scalelab/server.js
Environment=PORT=80
Environment=ASG_MIN=${asg_min}
Environment=ASG_MAX=${asg_max}
Environment=SCALE_HIGH=70
Environment=SCALE_LOW=30
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=2
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now scalelab
