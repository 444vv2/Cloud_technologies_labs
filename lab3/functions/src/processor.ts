import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { db } from "./db.ts";
import {
  type Measurement,
  type Processed,
  parseMeasurement,
  processCamera,
  processHumidity,
  processLight,
  processTemperature,
} from "./rules.ts";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const { RAW_TABLE, BUCKET } = process.env;

async function previousValue(m: Measurement): Promise<number | null> {
  const { rows } = await (
    await db()
  ).query(
    "SELECT value FROM measurements WHERE sensor_id = $1 AND measured_at < $2 ORDER BY measured_at DESC LIMIT 1",
    [m.sensor_id, m.measured_at],
  );
  return rows[0]?.value ?? null;
}

async function processMeasurement(m: Measurement): Promise<Processed> {
  switch (m.sensor_type) {
    case "temperature":
      return processTemperature(m);
    case "humidity":
      return processHumidity(m);
    case "light":
      return processLight(m, await previousValue(m));
    case "camera": {
      const head = await s3.send(
        new HeadObjectCommand({ Bucket: BUCKET, Key: m.object_key }),
      );
      return processCamera(m, head.ContentLength ?? 0);
    }
  }
}

async function handleRecord(
  body: string,
  receivedAt: string,
): Promise<Processed & { m: Measurement }> {
  const m = parseMeasurement(body);
  await ddb.send(
    new PutCommand({
      TableName: RAW_TABLE,
      Item: {
        ...JSON.parse(body),
        measured_at: m.measured_at,
        received_at: receivedAt,
      },
    }),
  );
  const p = await processMeasurement(m);
  await (
    await db()
  ).query(
    `INSERT INTO measurements (sensor_id, sensor_type, value, unit, lat, lon, measured_at, is_anomaly, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (sensor_id, measured_at) DO NOTHING`,
    [
      m.sensor_id,
      m.sensor_type,
      m.value,
      m.unit,
      m.location.lat,
      m.location.lon,
      m.measured_at,
      p.is_anomaly,
      p.details,
    ],
  );
  return { ...p, m };
}

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  const byType: Record<string, number> = {};
  for (const r of event.Records) {
    try {
      const { m, is_anomaly, details } = await handleRecord(
        r.body,
        new Date(Number(r.attributes.SentTimestamp)).toISOString(),
      );
      byType[m.sensor_type] = (byType[m.sensor_type] ?? 0) + 1;
      if (is_anomaly)
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "anomaly",
            sensor_id: m.sensor_id,
            value: m.value,
            details,
          }),
        );
    } catch (e) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "failed",
          messageId: r.messageId,
          attempt: Number(r.attributes.ApproximateReceiveCount),
          error: String(e),
          body: r.body.slice(0, 500),
        }),
      );
      batchItemFailures.push({ itemIdentifier: r.messageId });
    }
  }
  console.log(
    JSON.stringify({
      level: "info",
      msg: "batch",
      size: event.Records.length,
      ok: byType,
      failed: batchItemFailures.length,
    }),
  );
  return { batchItemFailures };
};
