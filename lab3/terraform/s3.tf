resource "aws_s3_bucket" "snapshots" {
  bucket_prefix = "${var.project_name}-snapshots-"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "snapshots" {
  bucket                  = aws_s3_bucket.snapshots.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  rule {
    id     = "expire-snapshots"
    status = "Enabled"
    filter {}
    expiration {
      days = 1
    }
  }
}
