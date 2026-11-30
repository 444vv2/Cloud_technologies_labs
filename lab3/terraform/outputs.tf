output "api_url" {
  value = aws_api_gateway_stage.v1.invoke_url
}

output "api_key" {
  value     = aws_api_gateway_api_key.emulator.value
  sensitive = true
}

output "queue_url" {
  value = aws_sqs_queue.telemetry.url
}

output "dlq_url" {
  value = aws_sqs_queue.dlq.url
}

output "raw_table" {
  value = aws_dynamodb_table.raw.name
}

output "snapshots_bucket" {
  value = aws_s3_bucket.snapshots.bucket
}

output "rds_endpoint" {
  value = aws_db_instance.main.address
}

output "processor_log_group" {
  description = "aws logs tail <this> --follow"
  value       = aws_cloudwatch_log_group.fn["processor"].name
}
