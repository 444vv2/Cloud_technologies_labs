# Лабораторна 3 — телеметрія датчиків на serverless AWS

Емулятор → API Gateway → SQS → Lambda → RDS Postgres + DynamoDB, знімки камери в S3, історія через `GET /sensors/{id}/history`. Приймання, обробка й читання працюють лише на serverless-сервісах, звичайним процесом є тільки емулятор.

```mermaid
flowchart LR
  E[Емулятор] -->|POST /measurements| GW[API Gateway] --> Q[(SQS)] --> P[λ processor] --> PG[(RDS Postgres)]
  P --> D[(DynamoDB)]
  Q -.3 спроби.-> DLQ[(DLQ)]
  E -->|POST /uploads + PUT| S3[(S3)]
  C[Клієнт] -->|GET history| GW --> H[λ history] --> PG & D
```

## Структура

```
lab3/
├─ emulator/     емулятор датчиків (Node 24, Dockerfile)
├─ functions/    Lambda на TypeScript: processor, history, upload-url
├─ terraform/    уся інфраструктура
└─ docs/         ARCHITECTURE, INGEST, PROCESSING, DATA, DLQ, NOSQL, BLOB
```

| Завдання                 | Де                                                 | Документ                                 |
| ------------------------ | -------------------------------------------------- | ---------------------------------------- |
| 1. Емулятор              | `emulator/`                                        | [emulator/README.md](emulator/README.md) |
| 2. Приймання в чергу     | `terraform/api.tf`, `sqs.tf`                       | [INGEST.md](docs/INGEST.md)              |
| 3. Обробка функціями     | `functions/src/processor.ts`, `rules.ts`           | [PROCESSING.md](docs/PROCESSING.md)      |
| 4. Збереження та історія | `functions/src/db.ts`, `history.ts`                | [DATA.md](docs/DATA.md)                  |
| 5. DLQ                   | `terraform/sqs.tf`                                 | [DLQ.md](docs/DLQ.md)                    |
| 6. DynamoDB              | `terraform/dynamodb.tf`, `history.ts?source=nosql` | [NOSQL.md](docs/NOSQL.md)                |
| 7. Камера + S3           | `functions/src/upload-url.ts`, `emulator`          | [BLOB.md](docs/BLOB.md)                  |
