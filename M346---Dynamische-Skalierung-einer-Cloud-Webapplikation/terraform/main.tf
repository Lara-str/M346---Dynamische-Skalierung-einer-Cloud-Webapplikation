# Holt automatisch die Standard-VPC deines Labs
data "aws_vpc" "default" {
  default = true
}

# Holt automatisch die dazugehörigen Subnets
data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

# Holt automatisch das aktuellste Ubuntu 22.04 Image
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }
}