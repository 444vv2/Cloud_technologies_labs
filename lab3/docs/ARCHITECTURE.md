# Архітектура

```mermaid
flowchart LR
  E[Емулятор<br/>temp / hum / light / cam] -- "POST /measurements<br/>x-api-key" --> GW[API Gateway REST<br/>валідація JSON-схемою]
  E -- "POST /uploads" --> GW
  GW -- "SendMessage<br/>(без коду)" --> Q[(SQS telemetry)]
  GW -- proxy --> U[λ upload-url]
  U -. presigned PUT .-> E
  E -- "PUT зображення" --> S3[(S3 snapshots<br/>приватний)]
  Q -- "event source mapping<br/>batch 10, max concurrency 5" --> P[λ processor<br/>диспетчер за sensor_type]
  Q -- "3 невдалі спроби" --> DLQ[(SQS telemetry-dlq)]
  P -- PutItem --> D[(DynamoDB raw<br/>sensor_id + measured_at)]
  P -- "INSERT ON CONFLICT<br/>TLS" --> PG[(RDS Postgres<br/>measurements)]
  P -- HeadObject --> S3
  C[Клієнт] -- "GET /sensors/{id}/history" --> GW -- proxy --> H[λ history]
  H --> PG
  H -- "?source=nosql" --> D
  H -. presigned GET .-> C
```

(«proxy» на стрілках означає тип інтеграції API Gateway `AWS_PROXY`, коли шлюз передає функції весь HTTP-запит.)

## Компоненти

| Компонент        | Сервіс                           | Навіщо                                                         |
| ---------------- | -------------------------------- | -------------------------------------------------------------- |
| Приймач          | API Gateway REST API             | перевіряє ключ і схему, кладе повідомлення в чергу|
| Черга            | SQS standard + DLQ               | буфер між приймачем і обробкою, повтори, ізоляція збоїв        |
| Обробка          | Lambda `processor`               | одна функція-диспетчер, тригер від SQS                         |
| Історія          | Lambda `history`                 | `GET /sensors/{id}/history` з Postgres або DynamoDB            |
| Presigned URL    | Lambda `upload-url`              | одноразові посилання на завантаження знімків                   |
| Реляційна БД     | RDS Postgres 16 (`db.t4g.micro`) | оброблені вимірювання                                          |
| Нереляційна БД   | DynamoDB on-demand               | сирі вимірювання                                               |
| Об'єктне сховище | S3                               | знімки камери                                                  |

## Terraform

| Файл                                                     | Що описує                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| `providers.tf`, `variables.tf`, `outputs.tf`             | провайдери, параметри (значення в `.env` як `TF_VAR_*`), вихідні значення |
| `network.tf`, `endpoints.tf`                             | VPC, приватні підмережі, security groups, gateway endpoints               |
| `iam.tf`                                                 | усі ролі та політики                                                      |
| `sqs.tf`, `dynamodb.tf`, `s3.tf`, `rds.tf`, `secrets.tf` | сховища даних і секрет із паролем БД                                      |
| `lambda.tf`                                              | функції, журнали, тригер від черги                                        |
| `api.tf`                                                 | API Gateway, API key, usage plan                                          |

## Мережа

Lambda `processor` і `history` працюють у двох приватних підмережах VPC, бо RDS не має публічної адреси. До DynamoDB і S3 вони ходять через **gateway VPC endpoints**. До Secrets Manager — через **interface endpoint**.

Security groups: `lambda` → порт 5432 → `db`. База приймає з'єднання тільки від функцій.

## Секрети

- Пароль БД генерує `random_password` у Terraform і кладе в **Secrets Manager** (`secrets.tf`). Функції мають у змінних середовища лише ARN секрету (`DB_SECRET_ARN`) і право `secretsmanager:GetSecretValue` саме на нього. Пароль читається один раз на холодному старті й тримається в пам'яті контейнера, тож у консолі Lambda його не видно.
- З'єднання з базою шифрується TLS: сертифікат RDS перевіряється за CA-бандлом runtime Lambda (`NODE_EXTRA_CA_CERTS`).
- API key генерує Terraform (`terraform output -raw api_key`).

