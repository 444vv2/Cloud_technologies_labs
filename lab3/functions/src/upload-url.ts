import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { cameraKeyPrefix } from "./rules.ts";

const s3 = new S3Client({});
const UPLOAD_URL_TTL_SEC = 300;

const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  let sensorId: unknown;
  try {
    sensorId = JSON.parse(event.body ?? "{}").sensor_id;
  } catch {
    return json(400, { message: "body must be JSON" });
  }
  if (typeof sensorId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(sensorId))
    return json(400, {
      message: "sensor_id is required ([A-Za-z0-9_-], up to 64 chars)",
    });

  const objectKey = `${cameraKeyPrefix(sensorId)}${new Date().toISOString()}-${randomUUID()}.bmp`;
  const uploadUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: process.env.BUCKET,
      Key: objectKey,
      ContentType: "image/bmp",
    }),
    { expiresIn: UPLOAD_URL_TTL_SEC },
  );
  return json(200, {
    upload_url: uploadUrl,
    object_key: objectKey,
    expires_in: UPLOAD_URL_TTL_SEC,
  });
};
