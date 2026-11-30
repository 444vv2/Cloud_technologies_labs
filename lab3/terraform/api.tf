resource "aws_api_gateway_rest_api" "main" {
  name = "${var.project_name}-api"

  endpoint_configuration {
    types = ["REGIONAL"]
  }
}

resource "aws_api_gateway_resource" "measurements" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  parent_id   = aws_api_gateway_rest_api.main.root_resource_id
  path_part   = "measurements"
}

resource "aws_api_gateway_model" "measurement" {
  rest_api_id  = aws_api_gateway_rest_api.main.id
  name         = "Measurement"
  content_type = "application/json"
  schema = jsonencode({
    "$schema"            = "http://json-schema.org/draft-04/schema#"
    type                 = "object"
    additionalProperties = false
    required             = ["sensor_id", "sensor_type", "value", "unit", "location", "measured_at"]
    properties = {
      sensor_id   = { type = "string", pattern = "^[A-Za-z0-9_-]{1,64}$" }
      sensor_type = { type = "string", enum = ["temperature", "humidity", "light", "camera"] }
      value       = { type = "number" }
      unit        = { type = "string", minLength = 1, maxLength = 16 }
      location = {
        type                 = "object"
        additionalProperties = false
        required             = ["lat", "lon"]
        properties = {
          lat = { type = "number", minimum = -90, maximum = 90 }
          lon = { type = "number", minimum = -180, maximum = 180 }
        }
      }
      measured_at = { type = "string", pattern = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$" }
      object_key  = { type = "string", maxLength = 256 }
    }
  })
}

resource "aws_api_gateway_request_validator" "body" {
  rest_api_id           = aws_api_gateway_rest_api.main.id
  name                  = "body"
  validate_request_body = true
}

resource "aws_api_gateway_method" "post_measurement" {
  rest_api_id          = aws_api_gateway_rest_api.main.id
  resource_id          = aws_api_gateway_resource.measurements.id
  http_method          = "POST"
  authorization        = "NONE"
  api_key_required     = true
  request_validator_id = aws_api_gateway_request_validator.body.id
  request_models       = { "application/json" = aws_api_gateway_model.measurement.name }
}

resource "aws_api_gateway_integration" "sqs" {
  rest_api_id             = aws_api_gateway_rest_api.main.id
  resource_id             = aws_api_gateway_resource.measurements.id
  http_method             = aws_api_gateway_method.post_measurement.http_method
  type                    = "AWS"
  integration_http_method = "POST"
  uri                     = "arn:aws:apigateway:${var.region}:sqs:path/${data.aws_caller_identity.current.account_id}/${aws_sqs_queue.telemetry.name}"
  credentials             = aws_iam_role.apigw_sqs.arn
  passthrough_behavior    = "NEVER"

  request_parameters = {
    "integration.request.header.Content-Type" = "'application/x-www-form-urlencoded'"
    "integration.request.header.Accept"       = "'application/json'"
  }

  request_templates = {
    "application/json" = "Action=SendMessage&MessageBody=$util.urlEncode($input.body)"
  }
}

resource "aws_api_gateway_method_response" "post_202" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  resource_id = aws_api_gateway_resource.measurements.id
  http_method = aws_api_gateway_method.post_measurement.http_method
  status_code = "202"
}

resource "aws_api_gateway_method_response" "post_500" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  resource_id = aws_api_gateway_resource.measurements.id
  http_method = aws_api_gateway_method.post_measurement.http_method
  status_code = "500"
}

resource "aws_api_gateway_integration_response" "sqs_202" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  resource_id = aws_api_gateway_resource.measurements.id
  http_method = aws_api_gateway_method.post_measurement.http_method
  status_code = aws_api_gateway_method_response.post_202.status_code

  response_templates = {
    "application/json" = "{\"message_id\": \"$input.path('$.SendMessageResponse.SendMessageResult.MessageId')\"}"
  }

  depends_on = [aws_api_gateway_integration.sqs]
}

resource "aws_api_gateway_integration_response" "sqs_500" {
  rest_api_id       = aws_api_gateway_rest_api.main.id
  resource_id       = aws_api_gateway_resource.measurements.id
  http_method       = aws_api_gateway_method.post_measurement.http_method
  status_code       = aws_api_gateway_method_response.post_500.status_code
  selection_pattern = "^[45]\\d{2}$"

  response_templates = {
    "application/json" = "{\"message\": \"queue unavailable\"}"
  }

  depends_on = [aws_api_gateway_integration.sqs]
}

resource "aws_api_gateway_gateway_response" "bad_body" {
  rest_api_id   = aws_api_gateway_rest_api.main.id
  response_type = "BAD_REQUEST_BODY"
  status_code   = "400"

  response_templates = {
    "application/json" = "{\"message\": \"$context.error.validationErrorString\"}"
  }
}

resource "aws_api_gateway_resource" "sensors" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  parent_id   = aws_api_gateway_rest_api.main.root_resource_id
  path_part   = "sensors"
}

resource "aws_api_gateway_resource" "sensor" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  parent_id   = aws_api_gateway_resource.sensors.id
  path_part   = "{sensor_id}"
}

resource "aws_api_gateway_resource" "history" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  parent_id   = aws_api_gateway_resource.sensor.id
  path_part   = "history"
}

resource "aws_api_gateway_resource" "uploads" {
  rest_api_id = aws_api_gateway_rest_api.main.id
  parent_id   = aws_api_gateway_rest_api.main.root_resource_id
  path_part   = "uploads"
}

locals {
  lambda_routes = {
    history = { resource_id = aws_api_gateway_resource.history.id, method = "GET", fn = aws_lambda_function.history }
    uploads = { resource_id = aws_api_gateway_resource.uploads.id, method = "POST", fn = aws_lambda_function.upload_url }
  }
}

resource "aws_api_gateway_method" "lambda" {
  for_each         = local.lambda_routes
  rest_api_id      = aws_api_gateway_rest_api.main.id
  resource_id      = each.value.resource_id
  http_method      = each.value.method
  authorization    = "NONE"
  api_key_required = true
}

resource "aws_api_gateway_integration" "lambda" {
  for_each                = local.lambda_routes
  rest_api_id             = aws_api_gateway_rest_api.main.id
  resource_id             = each.value.resource_id
  http_method             = aws_api_gateway_method.lambda[each.key].http_method
  type                    = "AWS_PROXY"
  integration_http_method = "POST"
  uri                     = each.value.fn.invoke_arn
}

resource "aws_lambda_permission" "apigw" {
  for_each      = local.lambda_routes
  statement_id  = "apigw-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = each.value.fn.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.main.execution_arn}/*/*"
}

resource "aws_api_gateway_deployment" "main" {
  rest_api_id = aws_api_gateway_rest_api.main.id

  triggers = {
    redeploy = sha1(jsonencode([
      aws_api_gateway_model.measurement.schema,
      aws_api_gateway_method.post_measurement,
      aws_api_gateway_integration.sqs,
      aws_api_gateway_integration_response.sqs_202,
      aws_api_gateway_integration_response.sqs_500,
      aws_api_gateway_gateway_response.bad_body,
      aws_api_gateway_method.lambda,
      aws_api_gateway_integration.lambda,
    ]))
  }

  lifecycle {
    create_before_destroy = true
  }

  depends_on = [
    aws_api_gateway_integration.sqs,
    aws_api_gateway_integration_response.sqs_202,
    aws_api_gateway_integration_response.sqs_500,
    aws_api_gateway_integration.lambda,
  ]
}

resource "aws_api_gateway_stage" "v1" {
  rest_api_id   = aws_api_gateway_rest_api.main.id
  deployment_id = aws_api_gateway_deployment.main.id
  stage_name    = "v1"
}

resource "random_password" "api_key" {
  length  = 40
  special = false
}

resource "aws_api_gateway_api_key" "emulator" {
  name  = "${var.project_name}-emulator"
  value = random_password.api_key.result
}

resource "aws_api_gateway_usage_plan" "main" {
  name = "${var.project_name}-plan"

  api_stages {
    api_id = aws_api_gateway_rest_api.main.id
    stage  = aws_api_gateway_stage.v1.stage_name
  }

  throttle_settings {
    rate_limit  = 500
    burst_limit = 1000
  }
}

resource "aws_api_gateway_usage_plan_key" "emulator" {
  key_id        = aws_api_gateway_api_key.emulator.id
  key_type      = "API_KEY"
  usage_plan_id = aws_api_gateway_usage_plan.main.id
}
