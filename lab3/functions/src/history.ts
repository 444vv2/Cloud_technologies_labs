import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { db } from "./db.ts";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const { RAW_TABLE, BUCKET } = process.env;
const DAY_MS = 24 * 3600 * 1000;
const MAX_LIMIT = 1000;
const READ_URL_TTL_SEC = 600;

const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function isoParam(v: string | undefined, def: Date, name: string): string {
  if (v === undefined) return def.toISOString();
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`${name} must be ISO 8601, got "${v}"`);
  return new Date(t).toISOString();
}

interface Item {
  sensor_id: string;
  sensor_type: string;
  value: number;
  unit: string;
  location: { lat: number; lon: number };
  measured_at: string;
  is_anomaly?: boolean;
  details?: Record<string, unknown>;
  object_key?: string;
  image_url?: string;
}

async function fromSql(
  sensorId: string,
  from: string,
  to: string,
  limit: number,
): Promise<Item[]> {
  const { rows } = await (
    await db()
  ).query(
    `SELECT sensor_id, sensor_type, value, unit, lat, lon, measured_at, is_anomaly, details
       FROM measurements
      WHERE sensor_id = $1 AND measured_at BETWEEN $2 AND $3
      ORDER BY measured_at DESC
      LIMIT $4`,
    [sensorId, from, to, limit],
  );
  return rows.map((r) => ({
    sensor_id: r.sensor_id,
    sensor_type: r.sensor_type,
    value: r.value,
    unit: r.unit,
    location: { lat: r.lat, lon: r.lon },
    measured_at: r.measured_at.toISOString(),
    is_anomaly: r.is_anomaly,
    details: r.details,
    object_key: r.details.object_key,
  }));
}

async function fromNoSql(
  sensorId: string,
  from: string,
  to: string,
  limit: number,
): Promise<Item[]> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: RAW_TABLE,
      KeyConditionExpression:
        "sensor_id = :id AND measured_at BETWEEN :from AND :to",
      ExpressionAttributeValues: { ":id": sensorId, ":from": from, ":to": to },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (out.Items ?? []) as Item[];
}

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const sensorId = event.pathParameters?.sensor_id ?? "";
  const q = event.queryStringParameters ?? {};
  let from: string, to: string;
  try {
    const now = new Date();
    to = isoParam(q.to, now, "to");
    from = isoParam(q.from, new Date(Date.parse(to) - DAY_MS), "from");
  } catch (e) {
    return json(400, { message: (e as Error).message });
  }
  const limit = q.limit === undefined ? 100 : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    return json(400, { message: `limit must be an integer 1..${MAX_LIMIT}` });
  if (from > to) return json(400, { message: "from must be before to" });

  const items = await (q.source === "nosql" ? fromNoSql : fromSql)(
    sensorId,
    from,
    to,
    limit,
  );

  await Promise.all(
    items.map(async (it) => {
      if (it.object_key)
        it.image_url = await getSignedUrl(
          s3,
          new GetObjectCommand({ Bucket: BUCKET, Key: it.object_key }),
          { expiresIn: READ_URL_TTL_SEC },
        );
    }),
  );
  return json(200, items);
};
