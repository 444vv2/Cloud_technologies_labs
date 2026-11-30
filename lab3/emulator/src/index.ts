import { randomFillSync } from "node:crypto";

const env = process.env;

function fail(msg: string): never {
  console.error(JSON.stringify({ level: "fatal", msg }));
  process.exit(1);
}

function required(name: string): string {
  const v = env[name];
  if (!v) fail(`missing env ${name}`);
  return v;
}

function intervalMs(name: string, def: number): number {
  const v = Number(env[name] ?? def);
  if (!Number.isInteger(v) || v < 20 || v > 100)
    fail(`${name} must be an integer in 20..100 ms, got "${env[name]}"`);
  return v;
}

const API_URL = required("API_URL").replace(/\/+$/, "");
const API_KEY = required("API_KEY");
const LAT = Number(required("LAT"));
const LON = Number(required("LON"));
const LOG_EVERY_MS = Number(required("LOG_EVERY_MS"));
const DURATION_SEC = Number(env.DURATION_SEC);
const ANOMALY_RATE = Number(env.ANOMALY_RATE);

interface Sensor {
  id: string;
  type: "temperature" | "humidity" | "light" | "camera";
  unit: string;
  intervalMs: number;
  value: number;
  step: number;
  min: number;
  max: number;
  spike: number;
  lat: number;
  lon: number;
}

const sensors: Sensor[] = [
  {
    id: required("TEMP_SENSOR_ID"),
    type: "temperature",
    unit: "C",
    intervalMs: intervalMs("TEMP_INTERVAL_MS", 50),
    value: 21,
    step: 0.5,
    min: -10,
    max: 40,
    spike: 120,
    lat: LAT,
    lon: LON,
  },
  {
    id: required("HUMIDITY_SENSOR_ID"),
    type: "humidity",
    unit: "%",
    intervalMs: intervalMs("HUMIDITY_INTERVAL_MS", 70),
    value: 45,
    step: 0.5,
    min: 10,
    max: 95,
    spike: 140,
    lat: LAT + 0.001,
    lon: LON,
  },
  {
    id: required("LIGHT_SENSOR_ID"),
    type: "light",
    unit: "lx",
    intervalMs: intervalMs("LIGHT_INTERVAL_MS", 100),
    value: 300,
    step: 15,
    min: 0,
    max: 2000,
    spike: 50000,
    lat: LAT,
    lon: LON + 0.001,
  },
];

const stats = new Map<string, { sent: number; errors: number }>();
for (const s of [...sensors.map((s) => s.id), required("CAMERA_SENSOR_ID")])
  stats.set(s, { sent: 0, errors: 0 });

function nextValue(s: Sensor): number {
  s.value = Math.min(
    s.max,
    Math.max(s.min, s.value + (Math.random() * 2 - 1) * s.step),
  );
  const v = Math.random() < ANOMALY_RATE ? s.spike : s.value;
  return Math.round(v * 100) / 100;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
}

let lastErrorLog = 0;
function recordError(sensorId: string, detail: string): void {
  stats.get(sensorId)!.errors++;
  if (Date.now() - lastErrorLog > 1000) {
    lastErrorLog = Date.now();
    console.error(
      JSON.stringify({ level: "error", sensor_id: sensorId, detail }),
    );
  }
}

async function sendMeasurement(
  s: Pick<Sensor, "id" | "type" | "unit" | "lat" | "lon">,
  value: number,
  extra: object = {},
): Promise<void> {
  try {
    const res = await post("/measurements", {
      sensor_id: s.id,
      sensor_type: s.type,
      value,
      unit: s.unit,
      location: { lat: s.lat, lon: s.lon },
      measured_at: new Date().toISOString(),
      ...extra,
    });
    if (res.status === 202) stats.get(s.id)!.sent++;
    else
      recordError(
        s.id,
        `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
      );
  } catch (e) {
    recordError(s.id, String(e));
  }
}

function noiseBmp(w = 320, h = 240): Buffer {
  const row = w * 3;
  const b = Buffer.alloc(54 + row * h);
  b.write("BM", 0);
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  randomFillSync(b, 54);
  return b;
}

async function cameraLoop(): Promise<void> {
  const cam = {
    id: required("CAMERA_SENSOR_ID"),
    type: "camera" as const,
    unit: "bytes",
    lat: LAT + 0.001,
    lon: LON + 0.001,
  };
  for (;;) {
    await new Promise((r) => setTimeout(r, 10_000 + Math.random() * 20_000));
    try {
      const res = await post("/uploads", { sensor_id: cam.id });
      if (res.status !== 200) {
        recordError(cam.id, `uploads HTTP ${res.status}: ${await res.text()}`);
        continue;
      }
      const { upload_url, object_key } = (await res.json()) as {
        upload_url: string;
        object_key: string;
      };
      const img = noiseBmp();
      const put = await fetch(upload_url, {
        method: "PUT",
        headers: { "content-type": "image/bmp" },
        body: img as unknown as BodyInit,
      });
      if (!put.ok) {
        recordError(
          cam.id,
          `S3 PUT ${put.status}: ${(await put.text()).slice(0, 200)}`,
        );
        continue;
      }

      await sendMeasurement(cam, img.length, { object_key });
      console.log(
        JSON.stringify({
          level: "info",
          msg: "snapshot uploaded",
          object_key,
          bytes: img.length,
        }),
      );
    } catch (e) {
      recordError(cam.id, String(e));
    }
  }
}

function logStats(final = false): void {
  const per = Object.fromEntries(stats);
  const total = [...stats.values()].reduce(
    (a, s) => ({ sent: a.sent + s.sent, errors: a.errors + s.errors }),
    { sent: 0, errors: 0 },
  );
  console.log(
    JSON.stringify({
      level: "info",
      msg: final ? "final stats" : "stats",
      ts: new Date().toISOString(),
      total,
      sensors: per,
    }),
  );
}

function stop(): void {
  logStats(true);
  process.exit(0);
}

console.log(
  JSON.stringify({
    level: "info",
    msg: "emulator started",
    api_url: API_URL,
    sensors: sensors.map((s) => ({
      id: s.id,
      type: s.type,
      interval_ms: s.intervalMs,
    })),
    camera: env.CAMERA_ENABLED === "true",
  }),
);
for (const s of sensors)
  setInterval(() => void sendMeasurement(s, nextValue(s)), s.intervalMs);
if (env.CAMERA_ENABLED === "true") void cameraLoop();
setInterval(logStats, LOG_EVERY_MS);
if (DURATION_SEC > 0) setTimeout(stop, DURATION_SEC * 1000);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
