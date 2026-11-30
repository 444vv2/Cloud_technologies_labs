variable "region" {
  type = string
}
variable "project_name" {
  type = string
}
variable "vpc_cidr" {
  type = string
}

variable "db_name" {
  type = string
}
variable "db_username" {
  type = string
}
variable "db_port" {
  type = number
}
variable "db_password_length" {
  type = number
}
variable "db_password_special" {
  type = bool
}
variable "db_instance_class" {
  type = string
}
variable "db_allocated_storage" {
  type = number
}
variable "db_storage_type" {
  type = string
}
variable "db_engine_version" {
  type = number
}
variable "db_engine" {
  type = string
}


variable "processor_timeout" {
  type = number
}
variable "processor_max_concurrency" {
  type = number
}
variable "max_receive_count" {
  type = number
}
variable "log_retention_days" {
  type = number
}

variable "from_port" {
  type = number
}
variable "to_port" {
  type = number
}
