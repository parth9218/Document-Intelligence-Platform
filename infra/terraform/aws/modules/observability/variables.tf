variable "project_name" {
  type        = string
  description = "Project identifier prefix for resource naming"
}

variable "environment" {
  type        = string
  description = "Target deployment environment (dev, stg, prod)"
}

variable "metric_namespace" {
  type        = string
  description = "CloudWatch metric namespace where the amazon-cloudwatch-observability OTLP pipeline publishes metrics"
  default     = "CWAgent"
}
