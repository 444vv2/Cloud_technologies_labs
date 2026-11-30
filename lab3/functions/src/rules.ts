export const SENSOR_TYPES = [
  "temperature",
  "humidity",
  "light",
  "camera",
] as const;
export type SensorType = (typeof SENSOR_TYPES)[number];

export interface Measurement {
  sensor_id: string;
  sensor_type: SensorType;
  value: number;
  unit: string;
  location: { lat: number; lon: number };
  measured_at: string;
  object_key?: string;
}

export interface Processed {
  is_anomaly: boolean;
  details: Record<string, unknown>;
}

export const MAX_IMAGE_BYTES = 1024 * 1024;
export const TEMP_RANGE_C = [-40, 85] as const;
export const LIGHT_MAX_LX = 100_000;
export const LIGHT_MAX_JUMP_LX = 500;

export function parseMeasurement(body: string): Measurement {
  const m = JSON.parse(body) as Measurement;
  if (
    typeof m.sensor_id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(m.sensor_id)
  )
    throw new Error("invalid sensor_id");
  if (!SENSOR_TYPES.includes(m.sensor_type))
    throw new Error(`unknown sensor_type ${m.sensor_type}`);
  if (typeof m.value !== "number" || !Number.isFinite(m.value))
    throw new Error("value must be a finite number");
  if (
    typeof m.location?.lat !== "number" ||
    typeof m.location?.lon !== "number"
  )
    throw new Error("invalid location");
  const t = Date.parse(m.measured_at);
  if (Number.isNaN(t)) throw new Error(`invalid measured_at ${m.measured_at}`);
  return { ...m, measured_at: new Date(t).toISOString() };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function processTemperature(m: Measurement): Processed {
  const [min, max] = TEMP_RANGE_C;
  return {
    is_anomaly: m.value < min || m.value > max,
    details: {
      fahrenheit: round2((m.value * 9) / 5 + 32),
      range_c: TEMP_RANGE_C,
    },
  };
}

export function processHumidity(m: Measurement): Processed {
  const outOfRange = m.value < 0 || m.value > 100;
  return {
    is_anomaly: outOfRange,
    details: outOfRange ? { reason: "humidity outside 0..100 %" } : {},
  };
}

export function processLight(
  m: Measurement,
  previous: number | null,
): Processed {
  const deviation = previous === null ? null : round2(m.value - previous);
  const reasons: string[] = [];
  if (m.value < 0 || m.value > LIGHT_MAX_LX)
    reasons.push(`light outside 0..${LIGHT_MAX_LX} lx`);
  if (deviation !== null && Math.abs(deviation) > LIGHT_MAX_JUMP_LX)
    reasons.push(`jump of ${deviation} lx`);
  return {
    is_anomaly: reasons.length > 0,
    details: {
      previous,
      deviation,
      ...(reasons.length && { reason: reasons.join("; ") }),
    },
  };
}

export function cameraKeyPrefix(sensorId: string): string {
  return `camera/${sensorId}/`;
}

export function processCamera(m: Measurement, objectBytes: number): Processed {
  if (!m.object_key?.startsWith(cameraKeyPrefix(m.sensor_id)))
    throw new Error("camera message without a valid object_key");
  const tooBig = objectBytes > MAX_IMAGE_BYTES;
  return {
    is_anomaly: tooBig,
    details: {
      object_key: m.object_key,
      bytes: objectBytes,
      ...(tooBig && { reason: "image larger than 1 MB" }),
    },
  };
}
