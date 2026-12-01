# Обробка даних

## Потік даних

```mermaid
sequenceDiagram
  participant E as Емулятор
  participant G as API Gateway
  participant Q as SQS telemetry
  participant P as λ processor
  participant D as DynamoDB raw
  participant R as RDS Postgres
  participant DLQ as SQS DLQ
  E->>G: POST /measurements (x-api-key)
  G->>G: перевірка ключа і JSON-схеми
  G->>Q: SendMessage(тіло як є)
  G-->>E: 202 {message_id}
  Q->>P: батч до 10 повідомлень
  loop кожне повідомлення
    P->>P: parseMeasurement (дата, тип, значення)
    P->>D: PutItem (сире повідомлення)
    P->>P: обробка за sensor_type
    P->>R: INSERT … ON CONFLICT DO NOTHING
  end
  P-->>Q: batchItemFailures = [невдалі]
  Q->>Q: невдалі знову видимі через visibility timeout
  Q->>DLQ: після 3-ї невдалої спроби
```

Код функції: [functions/src/processor.ts](../functions/src/processor.ts). Правила обробки: [functions/src/rules.ts](../functions/src/rules.ts), до них є тести [rules.test.ts](../functions/src/rules.test.ts).

## Обробка за типами

| Тип | Дія | Що зберігається в `details` |
|---|---|---|
| `temperature` | перевірка діапазону −40..85 °C, перерахунок у °F | `fahrenheit`, `range_c` |
| `humidity` | перевірка діапазону 0..100 %, позначення аномалії | `reason` для аномалії |
| `light` | відхилення від попереднього вимірювання цього датчика (з БД); аномалія, якщо < 0, > 100 000 lx або стрибок > 500 lx | `previous`, `deviation`, `reason` |
| `camera` | `HeadObject` у S3: об'єкт існує, ключ належить цьому датчику, розмір ≤ 1 МБ | `object_key`, `bytes` |

Аномалії не відкидаються: вони зберігаються з `is_anomaly = true` і пишуться в журнал рядком `"msg":"anomaly"`. Емулятор навмисно генерує близько 0,5 % таких значень (`ANOMALY_RATE`).

## Чому одна функція

Розглядали два варіанти:

- **Одна функція** Одна черга → одна Lambda → `switch (sensor_type)`.
- **Функція на тип.** SNS-тема з фільтрами підписок → 3 черги (кожна зі своєю DLQ) → 3 Lambda.

Обрали одну функцію, бо:
- **Логіка на тип маленька** (кілька рядків у `rules.ts`), а спільна частина однакова для всіх: розбір, запис у DynamoDB, запис у Postgres, ідемпотентність. При окремих функціях довелося б тричі дублювати розгортання.
- **Інфраструктура втричі простіша**: одна черга, одна DLQ, один event source mapping, одна роль. Немає SNS і фільтрів підписок.
- **Контроль з'єднань з БД**: одна `maximum_concurrency = 5` обмежує всі з'єднання обробки. Із трьома функціями ліміти довелося б ділити між ними.
- **Новий тип датчика** додається новою гілкою `case` і значенням у `enum` схеми.

## Параметри тригера

- `batch_size = 10`, `maximum_batching_window_in_seconds = 1`: менше викликів, а отже дешевше. Затримка при цьому не більше 1 с.
- `scaling_config.maximum_concurrency = 5`: не більше 5 одночасних екземплярів, тобто не більше 5 з'єднань з базою від обробки.
- `visibility_timeout = 6 × timeout функції = 180 с`: рекомендація AWS, щоб повідомлення не стало видимим знову, поки його ще обробляють.
- Пропускна здатність: ~10 мс на повідомлення → 5 екземплярів × ~100 повідомлень/с = ~500 повідомлень/с при потоці від емулятора ~40–150/с.

## Ідемпотентність

- **Postgres:** унікальний індекс `(sensor_id, measured_at)` і `INSERT … ON CONFLICT (sensor_id, measured_at) DO NOTHING`. Повторна вставка нічого не змінює.
- **DynamoDB:** ключ елемента `(sensor_id, measured_at)`. Повторний `PutItem` перезаписує той самий елемент тими самими даними.
- **Канонічний час:** `measured_at` нормалізується до `Date#toISOString()` (`…T10:00:00.000Z`). Тому `10:00:00Z` і `10:00:00.000Z` дають один і той самий ключ в обох базах.
