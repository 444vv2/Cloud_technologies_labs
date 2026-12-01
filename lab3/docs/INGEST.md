# Приймання даних

`POST {api_url}/measurements`, заголовки `content-type: application/json` і `x-api-key: <ключ>`.

## Схема повідомлення

| Поле | Тип | Обов'язкове | Обмеження |
|---|---|---|---|
| `sensor_id` | string | так | `^[A-Za-z0-9_-]{1,64}$` |
| `sensor_type` | string | так | `temperature` \| `humidity` \| `light` \| `camera` |
| `value` | number | так | |
| `unit` | string | так | 1–16 символів (`C`, `%`, `lx`, `bytes`) |
| `location` | object | так | `lat` ∈ [-90, 90], `lon` ∈ [-180, 180] |
| `measured_at` | string | так | ISO 8601 у UTC: `YYYY-MM-DDThh:mm:ss[.fff]Z` |
| `object_key` | string | лише для камери | ключ у S3 (див. [BLOB.md](BLOB.md)) |

Зайві поля відхиляються (`additionalProperties: false`). Схема описана в `aws_api_gateway_model.measurement` у [api.tf](../terraform/api.tf).

## Приклад

```bash
API=$(terraform -chdir=terraform output -raw api_url)
KEY=$(terraform -chdir=terraform output -raw api_key)

curl -i -X POST "$API/measurements" \
  -H "content-type: application/json" -H "x-api-key: $KEY" \
  -d '{"sensor_id":"temp-001","sensor_type":"temperature","value":21.5,"unit":"C",
       "location":{"lat":50.4501,"lon":30.5234},"measured_at":"2026-11-22T10:00:00.000Z"}'
```

| Випадок | Відповідь |
|---|---|
| валідне повідомлення | `202 {"message_id":"5fea7756-0ea4-451a-a703-a558b933e274"}` |
| немає або хибний ключ | `403 {"message":"Forbidden"}` |
| не вистачає поля / не той тип | `400 {"message":"[object has missing required properties ([\"value\"])]"}` |
| `sensor_type: "radar"` | `400 {"message":"[instance value (\"radar\") not found in enum ...]"}` |
| тіло не JSON (`content-type` інший) | `415 Unsupported Media Type` |

## Як це влаштовано

Це REST API (v1) з інтеграцією типу `AWS` напряму в `sqs:SendMessage`, без функції. Ключ перевіряє API Gateway (`api_key_required` + usage plan), тіло перевіряє request validator за JSON-схемою. Помилку валідації `BAD_REQUEST_BODY` gateway response перетворює на 400 з `$context.error.validationErrorString`. Тіло запиту в незмінному вигляді стає `MessageBody`, а з відповіді SQS mapping template бере `MessageId`.

## Чому приймач не обробляє дані сам

1. **Швидкість і доступність прийому.** Запис у SQS займає одиниці мілісекунд і майже ніколи не відмовляє. Якщо обробка повільна (база, S3) або зламалась, датчики цього не помічають і дані не губляться: вони чекають у черзі до 1 доби.
2. **Згладжування піків.** Датчики шлють до 150 запитів/с, а база витримує обмежену кількість з'єднань. Черга вирівнює навантаження: обробник бере повідомлення батчами з контрольованою паралельністю (`maximum_concurrency = 5`).
3. **Повтори та ізоляція збоїв.** Якщо повідомлення не вдалося обробити, воно повертається в чергу, а після 3 спроб переходить у DLQ.
4. **Ціна.** Без функції на прийомі за кожне повідомлення не платимо за виклик Lambda: обробник отримує по 10 повідомлень за виклик.
