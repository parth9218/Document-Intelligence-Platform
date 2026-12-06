output "dashboard_name" {
  value       = aws_cloudwatch_dashboard.observability.dashboard_name
  description = "Name of the CloudWatch observability dashboard"
}

output "dashboard_arn" {
  value       = aws_cloudwatch_dashboard.observability.dashboard_arn
  description = "ARN of the CloudWatch observability dashboard"
}
