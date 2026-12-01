# Черга недоставлених повідомлень (DLQ)

## Налаштування

У [sqs.tf](../terraform/sqs.tf):

```hcl
resource "aws_sqs_queue" "telemetry" {
  visibility_timeout_seconds = 6 * var.processor_timeout   # 180 с
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count            # 3
  })
}
resource "aws_sqs_queue" "dlq" {
  message_retention_seconds = 1209600                      # 14 днів
}
```

Event source mapping має `function_response_types = ["ReportBatchItemFailures"]`. Функція повертає в чергу лише невдалі повідомлення батчу, а успішні видаляються. Без цього одне погане повідомлення змушувало б повторювати весь батч, і разом із ним у DLQ потрапили б 9 добрих повідомлень.
