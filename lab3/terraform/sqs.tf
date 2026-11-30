resource "aws_sqs_queue" "dlq" {
  name                      = "${var.project_name}-telemetry-dlq"
  message_retention_seconds = 1209600
}

resource "aws_sqs_queue" "telemetry" {
  name                       = "${var.project_name}-telemetry"
  visibility_timeout_seconds = 6 * var.processor_timeout
  message_retention_seconds  = 86400

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count
  })
}
