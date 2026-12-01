# Збереження і читання історії

## Схема

```sql
CREATE TABLE measurements (
  id          BIGSERIAL PRIMARY KEY,
  sensor_id   TEXT NOT NULL,
  sensor_type TEXT NOT NULL CHECK (sensor_type IN ('temperature','humidity','light','camera')),
  value       DOUBLE PRECISION NOT NULL,
  unit        TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  measured_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_anomaly  BOOLEAN NOT NULL DEFAULT false,
  details     JSONB NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX measurements_sensor_time_uq ON measurements (sensor_id, measured_at);
```

## Чому одна таблиця з полем типу, а не таблиця на тип

- Усі типи мають **однакову форму**: одне числове значення, одиниця, координати й час. Відмінності між типами невеликі (°F для температури, відхилення для освітленості, ключ об'єкта для камери) і поміщаються в `details JSONB`.
- Запит історії однаковий для всіх датчиків, і окремі таблиці потребували б `UNION` або вибору таблиці за типом.
- Новий тип датчика не потребує міграції схеми.

### Індекс

`UNIQUE (sensor_id, measured_at)` виконує дві ролі:
1. **Ідемпотентність:** на ньому працює `ON CONFLICT DO NOTHING`.
2. **Запит історії:** `WHERE sensor_id = $1 AND measured_at BETWEEN $2 AND $3 ORDER BY measured_at DESC LIMIT $4` — це один діапазонний прохід B-tree у зворотному напрямку, без сортування. Окремий індекс `DESC` не потрібен, бо B-tree однаково читається в обидва боки.

## Запит історії

`GET {api_url}/sensors/{sensor_id}/history?from=&to=&limit=[&source=nosql]`, заголовок `x-api-key`.

| Параметр | За замовчуванням | Обмеження |
|---|---|---|
| `from` | `to − 24 год` | ISO 8601 |
| `to` | зараз | ISO 8601 |
| `limit` | 100 | 1..1000 |
| `source` | Postgres | `nosql` — читати з DynamoDB ([NOSQL.md](NOSQL.md)) |

```bash
curl -s "$API/sensors/light-001/history?from=2026-11-22T10:00:00Z&to=2026-11-22T11:00:00Z&limit=2" \
  -H "x-api-key: $KEY"
```

```json
[
  {
    "sensor_id": "light-001", "sensor_type": "light", "value": 312.4, "unit": "lx",
    "location": { "lat": 50.4501, "lon": 30.5244 },
    "measured_at": "2026-11-22T10:59:59.912Z",
    "is_anomaly": false,
    "details": { "previous": 305.1, "deviation": 7.3 }
  },
  {
    "sensor_id": "light-001", "sensor_type": "light", "value": 305.1, "unit": "lx",
    "location": { "lat": 50.4501, "lon": 30.5244 },
    "measured_at": "2026-11-22T10:59:59.811Z",
    "is_anomaly": false,
    "details": { "previous": 298.6, "deviation": 6.5 }
  }
]
```

Для камери кожен елемент містить ще `image_url`: підписане посилання на читання, дійсне 10 хв ([BLOB.md](BLOB.md)).

Помилки повертаються як `400 {"message": "..."}`: `from`/`to` не ISO 8601, `limit` поза 1..1000 або `from > to`.

## Як функція підключається до бази

```
λ (VPC, SG lambda) ──TLS, логін/пароль із env──► RDS Postgres (SG db: порт 5432 лише від SG lambda)
```

1. Функції `processor` і `history` працюють у приватних підмережах тієї ж VPC, що й база.
2. Адреса інстансу, порт, користувач і назва БД передаються змінними середовища, які задає Terraform (`local.db_env` у [lambda.tf](../terraform/lambda.tf)). **Пароль — у Secrets Manager**: у змінних є лише `DB_SECRET_ARN`, а [db.ts](../functions/src/db.ts) читає значення через `GetSecretValue` один раз на холодному старті й кешує його в пам'яті контейнера.
3. З'єднання шифрується TLS (`rejectUnauthorized: true`). Сертифікат RDS підписаний власним центром Amazon RDS, тому Terraform задає `NODE_EXTRA_CA_CERTS=/var/runtime/ca-cert.pem`: цей файл є в runtime Lambda, але починаючи з Node 20 не підключається автоматично.
4. З'єднання створюється **один раз на контейнер** (змінна модуля) і використовується повторно в наступних викликах. Якщо з'єднання розірвалось, наступний виклик відкриває нове.

## Чому кількість з'єднань — обмеження для serverless

- **Кожен екземпляр Lambda — окремий процес зі своїм з'єднанням.** При піку Lambda масштабується до сотень або тисяч паралельних екземплярів, і кожен відкриває з'єднання з базою.
- **Postgres розрахований на обмежену кількість з'єднань.** Кожне з'єднання — окремий процес бекенду з власною пам'яттю. `max_connections` для `db.t4g.micro` (1 ГБ RAM) становить приблизно 80–100. Коли ліміт вичерпано, нові з'єднання отримують `too many connections`, а пам'ять, віддана під з'єднання, не йде на кеш даних.

Як це вирішено тут:
1. **`maximum_concurrency = 5`** у тригері SQS: обробка ніколи не займе більше 5 з'єднань, а надлишок повідомлень просто чекає в черзі. Тобто з'єднання обмежено на боці функцій.
2. **Одне з'єднання на контейнер**, яке використовується повторно між викликами.

