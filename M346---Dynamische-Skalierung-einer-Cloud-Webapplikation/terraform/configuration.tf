
# ==========================================
# SECURITY GROUP - LOAD BALANCER
# ==========================================

resource "aws_security_group" "alb" {
  name        = "m346-alb-sg"
  description = "Security Group fuer den Load Balancer"
  vpc_id      = data.aws_vpc.default.id

  # HTTP-Anfragen aus dem Internet erlauben
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Ausgehenden Verkehr erlauben
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "M346-ALB-SecurityGroup"
  }
}

# ==========================================
# SECURITY GROUP - EC2
# ==========================================

resource "aws_security_group" "ec2" {
  name        = "m346-ec2-sg"
  description = "Security Group fuer die EC2-Instanzen"
  vpc_id      = data.aws_vpc.default.id

  # Nur Anfragen vom Load Balancer erlauben
  ingress {
    from_port       = var.app_port
    to_port         = var.app_port
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }

  # Internetzugriff fuer GitHub und Installationen
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "M346-EC2-SecurityGroup"
  }
}

# ==========================================
# LAUNCH TEMPLATE
# ==========================================

resource "aws_launch_template" "web" {
  name_prefix   = "m346-web-"
  image_id      = data.aws_ami.ubuntu.id
  instance_type = var.instance_type
  #Dadurch wird die detaillierte Überwachung der EC2-Instanzen aktiviert. 
  #Die CPU-Metriken werden jede Minute statt alle fünf Minuten erfasst. 
  #Das ist für eure Live-Demonstration hilfreich, kann aber zusätzliche Kosten verursachen.
  monitoring {
    enabled = true
  }

  # Netzwerkkonfiguration
  network_interfaces {
    associate_public_ip_address = true
    security_groups             = [aws_security_group.ec2.id]
  }

  # Webapplikation automatisch installieren
  user_data = base64encode(file("${path.module}/user_data.sh"))

  # Name der EC2-Instanzen
  tag_specifications {
    resource_type = "instance"

    tags = {
      Name = "M346-Webserver"
    }
  }
}

# ==========================================
# APPLICATION LOAD BALANCER
# ==========================================

resource "aws_lb" "web" {
  name               = "m346-web-alb"
  internal           = false
  load_balancer_type = "application"
  security_groups    = [aws_security_group.alb.id]
  subnets            = data.aws_subnets.default.ids

  tags = {
    Name = "M346-LoadBalancer"
  }
}


# ==========================================
# TARGET GROUP
# ==========================================

resource "aws_lb_target_group" "web" {
  name        = "m346-web-tg"
  port        = var.app_port
  protocol    = "HTTP"
  vpc_id      = data.aws_vpc.default.id
  target_type = "instance"

  health_check {
    enabled             = true
    path                = "/"
    protocol            = "HTTP"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 2
    matcher             = "200"
  }

  tags = {
    Name = "M346-TargetGroup"
  }
}

# ==========================================
# LOAD BALANCER LISTENER
# ==========================================

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.web.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.web.arn
  }
}

# ==========================================
# AUTO SCALING GROUP
# ==========================================

resource "aws_autoscaling_group" "web" {
  name                = "m346-web-asg"
  min_size            = var.min_size
  max_size            = var.max_size
  desired_capacity    = var.desired_capacity
  vpc_zone_identifier = data.aws_subnets.default.ids
  enabled_metrics = [
    "GroupMinSize",
    "GroupMaxSize",
    "GroupDesiredCapacity",
    "GroupInServiceInstances",
    "GroupTotalInstances"
  ]

  metrics_granularity = "1Minute"

  # Launch Template verwenden
  launch_template {
    id      = aws_launch_template.web.id
    version = "$Latest"
  }

  # Mit der Target Group verbinden
  target_group_arns = [aws_lb_target_group.web.arn]

  # Zustand der Webserver ueberpruefen
  health_check_type         = "ELB"
  health_check_grace_period = 300

  # Zeit fuer das Starten neuer Instanzen
  default_instance_warmup = 300

  # Name der EC2-Instanzen
  tag {
    key                 = "Name"
    value               = "M346-Webserver"
    propagate_at_launch = true
  }

  # Automatische Skalierung nicht rueckgaengig machen
  lifecycle {
    ignore_changes = [desired_capacity]
  }

  depends_on = [aws_lb_listener.http]
}

# ==========================================
# AUTO SCALING POLICY - CPU AUSLASTUNG
# ==========================================

resource "aws_autoscaling_policy" "cpu" {
  name                   = "m346-cpu-scaling"
  autoscaling_group_name = aws_autoscaling_group.web.name
  policy_type            = "TargetTrackingScaling"

  target_tracking_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ASGAverageCPUUtilization"
    }

    target_value     = var.cpu_target
    disable_scale_in = false
  }
}

# ==========================================
# CLOUDWATCH DASHBOARD
# ==========================================

resource "aws_cloudwatch_dashboard" "web" {
  dashboard_name = "M346-Autoscaling-Monitoring"

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6

        properties = {
          title  = "Durchschnittliche CPU-Auslastung"
          region = var.aws_region
          period = 60
          stat   = "Average"

          metrics = [
            [
              "AWS/EC2",
              "CPUUtilization",
              "AutoScalingGroupName",
              aws_autoscaling_group.web.name
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 0
        width  = 12
        height = 6

        properties = {
          title  = "Anzahl aktiver EC2-Instanzen"
          region = var.aws_region
          period = 60
          stat   = "Average"

          metrics = [
            [
              "AWS/AutoScaling",
              "GroupInServiceInstances",
              "AutoScalingGroupName",
              aws_autoscaling_group.web.name
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 6
        width  = 12
        height = 6

        properties = {
          title  = "Anzahl HTTP-Anfragen"
          region = var.aws_region
          period = 60
          stat   = "Sum"

          metrics = [
            [
              "AWS/ApplicationELB",
              "RequestCount",
              "LoadBalancer",
              aws_lb.web.arn_suffix
            ]
          ]
        }
      }
    ]
  })
}


