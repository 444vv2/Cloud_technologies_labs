# Бінарні дані в об'єктному сховищі

Четвертий датчик — камера `cam-001`. Кожні 10–30 с вона робить знімок: BMP 320×240, близько 230 КБ.

## Послідовність

```mermaid
sequenceDiagram
  participant C as Камера (емулятор)
  participant G as API Gateway
  participant U as λ upload-url
  participant S as S3 snapshots
  participant Q as SQS
  participant P as λ processor
  participant DB as Postgres / DynamoDB
  participant H as λ history

  C->>G: POST /uploads {sensor_id} + x-api-key
  G->>U: invoke
  U->>U: key = camera/{sensor_id}/{час}-{uuid}.bmp<br/>presign PutObject, 5 хв
  U-->>C: {upload_url, object_key}
  C->>S: PUT upload_url (тіло = зображення, content-type: image/bmp)
  S-->>C: 200
  C->>G: POST /measurements {sensor_type: camera, value: bytes, object_key}
  G->>Q: SendMessage (лише метадані, ~300 Б)
  Q->>P: батч
  P->>S: HeadObject(object_key) — існує? розмір ≤ 1 МБ?
  P->>DB: INSERT (details.object_key) / PutItem
  Note over H: пізніше
  H->>DB: історія cam-001
  H->>H: presign GetObject на кожен object_key, 10 хв
  H-->>G: [{…, image_url}]
```

Код: [upload-url.ts](../functions/src/upload-url.ts), камера в [processor.ts](../functions/src/processor.ts), `image_url` у [history.ts](../functions/src/history.ts), `cameraLoop` в [emulator/src/index.ts](../emulator/src/index.ts).

Перевірка:
```bash
curl -s "$API/sensors/cam-001/history?limit=1" -H "x-api-key: $KEY" | jq -r '.[0].image_url'
# відкрити URL у браузері протягом 10 хв -> зображення; через 10 хв -> 403 AccessDenied (Request has expired)
```

## Чому бінарні дані не передають через чергу і не зберігають у базі

**Черга:**
- SQS обмежує повідомлення 1 МіБ (до серпня 2025 року — 256 КБ) і приймає лише текст. Зображення довелося б кодувати в base64 (+33 %), і знімок до 1 МБ разом із JSON уже не вміщається.
- Черга тарифікується шматками по 64 КБ: 1 МБ — це 16 запитів замість одного, і так на кожному кроці (send, receive).
- Черга — це канал повідомлень про події, а не транспорт даних. Великі тіла сповільнюють кожного споживача, навіть того, якому картинка не потрібна.
- Повторна доставка і DLQ ганяли б мегабайти по колу.

**База:**
- Реляційна БД зберігає дані на дорогих SSD-томах і в буферному кеші. BLOB-и витісняють з кешу корисні рядки, роздувають бекапи, WAL і реплікацію.
- DynamoDB обмежує елемент 400 КБ і бере плату за кожен 1 КБ запису.
- Віддавати файл клієнту через БД означає гнати байти через функцію і з'єднання з базою.

**Об'єктне сховище (S3)** створене саме для цього: необмежений обсяг, ~$0.023 за ГБ на місяць, 11 дев'яток надійності, видача напряму клієнту, lifecycle-правила. У черзі й базі лежить лише **ключ об'єкта** (кілька десятків байтів).

## Що таке підписаний URL (presigned URL)

Звичайне HTTPS-посилання на конкретний об'єкт S3, у параметрах якого записано:
- хто дає доступ (`X-Amz-Credential`, тобто ключ ролі функції);
- до якої операції (`PUT` або `GET`), об'єкта і заголовків (тут підписаний `content-type: image/bmp`);
- коли посилання створене і скільки діє (`X-Amz-Date`, `X-Amz-Expires`: 300 с на завантаження, 600 с на читання);
- підпис `X-Amz-Signature`: HMAC-SHA256 від усього переліченого, обчислений секретним ключем ролі.

S3 перевіряє підпис і термін дії й виконує операцію **від імені ролі, яка підписала URL**. Тому роль `upload-url` має `s3:PutObject`, а роль `history` має `s3:GetObject`. Сам клієнт не має жодних AWS-облікових даних.

Чим це добре:
- **бакет повністю приватний** (`block_public_access`), доступ має лише той, кому видали посилання, і лише до одного об'єкта на кілька хвилин;
- **байти не йдуть через функцію чи API Gateway**: клієнт працює з S3 напряму, тому немає ліміту 6 МБ на payload Lambda і не треба платити за час її роботи;
- підпис створюється локально (без звернення до AWS), тож це швидко й дешево.

Обмеження: протягом терміну дії посиланням може скористатися будь-хто, у кого воно є. Тому строки короткі, а ключі містять UUID, і вгадати їх не можна. Розмір presigned PUT не обмежує, тому розмір ≤ 1 МБ перевіряє `processor` через `HeadObject`. Знімки автоматично видаляються lifecycle-правилом через 1 день.
