import { Client } from "pg";
import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

const host = process.env.DB_HOST!;
const port = Number(process.env.DB_PORT);
const user = process.env.DB_USER!;
const database = process.env.DB_NAME!;
const secretArn = process.env.DB_SECRET_ARN!;

const secrets = new SecretsManagerClient({});
let password: string | undefined;

async function dbPassword(): Promise<string> {
  if (password) return password;
  const out = await secrets.send(
    new GetSecretValueCommand({ SecretId: secretArn }),
  );
  password = (JSON.parse(out.SecretString!) as { password: string }).password;
  return password;
}

const SCHEMA = `
BEGIN;
SELECT pg_advisory_xact_lock(3003);
CREATE TABLE IF NOT EXISTS measurements (
  id          BIGSERIAL PRIMARY KEY,
  sensor_id   TEXT NOT NULL,
  sensor_type TEXT NOT NULL CHECK (sensor_type IN ('temperature', 'humidity', 'light', 'camera')),
  value       DOUBLE PRECISION NOT NULL,
  unit        TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  measured_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_anomaly  BOOLEAN NOT NULL DEFAULT false,
  details     JSONB NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS measurements_sensor_time_uq ON measurements (sensor_id, measured_at);
COMMIT;`;

let client: Client | undefined;

export async function db(): Promise<Client> {
  if (client) return client;
  const c = new Client({
    host,
    port,
    user,
    database,
    password: await dbPassword(),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 5000,
  });
  const drop = () => {
    if (client === c) client = undefined;
  };
  c.on("error", drop);
  c.on("end", drop);
  await c.connect();
  await c.query(SCHEMA);
  client = c;
  return c;
}
