data "archive_file" "fn" {
  for_each    = toset(["processor", "history", "upload-url"])
  type        = "zip"
  source_dir  = "${path.module}/../functions/dist/${each.key}"
  output_path = "${path.module}/build/${each.key}.zip"
}

resource "aws_cloudwatch_log_group" "fn" {
  for_each          = data.archive_file.fn
  name              = "/aws/lambda/${var.project_name}-${each.key}"
  retention_in_days = var.log_retention_days
}

locals {
  db_env = {
    DB_HOST             = aws_db_instance.main.address
    DB_PORT             = var.db_port
    DB_USER             = var.db_username
    DB_NAME             = var.db_name
    DB_SECRET_ARN       = aws_secretsmanager_secret.db.arn
    NODE_EXTRA_CA_CERTS = "/var/runtime/ca-cert.pem"
  }
}

resource "aws_lambda_function" "processor" {
  function_name    = "${var.project_name}-processor"
  role             = aws_iam_role.fn["processor"].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.fn["processor"].output_path
  source_code_hash = data.archive_file.fn["processor"].output_base64sha256
  timeout          = var.processor_timeout
  memory_size      = 256

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda.id]
  }

  environment {
    variables = merge(local.db_env, {
      RAW_TABLE = aws_dynamodb_table.raw.name
      BUCKET    = aws_s3_bucket.snapshots.bucket
    })
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.fn_base]
}

resource "aws_lambda_event_source_mapping" "processor" {
  event_source_arn                   = aws_sqs_queue.telemetry.arn
  function_name                      = aws_lambda_function.processor.arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 1
  function_response_types            = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = var.processor_max_concurrency
  }

  depends_on = [aws_iam_role_policy.processor]
}

resource "aws_lambda_function" "history" {
  function_name    = "${var.project_name}-history"
  role             = aws_iam_role.fn["history"].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.fn["history"].output_path
  source_code_hash = data.archive_file.fn["history"].output_base64sha256
  timeout          = 10
  memory_size      = 256

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda.id]
  }

  environment {
    variables = merge(local.db_env, {
      RAW_TABLE = aws_dynamodb_table.raw.name
      BUCKET    = aws_s3_bucket.snapshots.bucket
    })
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.fn_base]
}

resource "aws_lambda_function" "upload_url" {
  function_name    = "${var.project_name}-upload-url"
  role             = aws_iam_role.fn["upload-url"].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.fn["upload-url"].output_path
  source_code_hash = data.archive_file.fn["upload-url"].output_base64sha256
  timeout          = 5
  memory_size      = 128

  environment {
    variables = { BUCKET = aws_s3_bucket.snapshots.bucket }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.fn_base]
}
