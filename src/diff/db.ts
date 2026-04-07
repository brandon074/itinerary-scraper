import mysql from "mysql2/promise";
import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from "@aws-sdk/client-secrets-manager";
import { fromSSO } from "@aws-sdk/credential-provider-sso";
import { portNamesMatch } from "./port-name-match";
import type {
  DbConfig,
  DbShip,
  DbSailing,
  DbPortCall,
  SailingTimeUpdate,
  PortCallTimeUpdate,
  PortCallNameUpdate,
  PortCallReplacementUpdate,
  NewSailingCreateUpdate,
  RemovedSailingDeleteUpdate,
  SailingTitleUpdate,
} from "./types";

// ─── AWS Secrets Manager ────────────────────────────────────────────

/** Cache fetched secrets so we only call AWS once per line per run. */
const secretCache = new Map<string, DbConfig>();

/**
 * Expected JSON shape of the secret stored in AWS Secrets Manager.
 * Keys: host, username, password, database.  Port is optional (defaults to 3306).
 */
interface AwsDbSecret {
  host: string;
  port?: number | string;
  username: string;
  password: string;
  database: string;
}

/**
 * Map CLI line IDs to the secret name segment used in AWS Secrets Manager.
 * Most lines use their own ID; NCL uses "norwegian".
 */
const SECRET_NAME_MAP: Record<string, string> = {
  ncl: "norwegian",
};

/**
 * Fetch DB credentials from AWS Secrets Manager.
 *
 * Secret naming convention:  {env}/mysql/{secretName}
 *   env = "dev" (default) or "prod"
 *   e.g. "dev/mysql/carnival", "prod/mysql/norwegian" (for NCL)
 *
 * Override the full prefix with AWS_SECRET_PREFIX env var.
 * Override the region with AWS_REGION env var (default: "us-east-1").
 *
 * Returns null if the secret doesn't exist or AWS isn't configured.
 */
async function fetchSecretConfig(
  lineId: string,
  env: string
): Promise<DbConfig | null> {
  // Check cache first (include env in key so dev/prod don't collide)
  const cacheKey = `${env}|${lineId.toLowerCase()}`;
  if (secretCache.has(cacheKey)) {
    return secretCache.get(cacheKey)!;
  }

  const prefix = process.env.AWS_SECRET_PREFIX || `${env}/mysql`;
  const secretSegment = SECRET_NAME_MAP[lineId.toLowerCase()] ?? lineId.toLowerCase();
  const secretName = `${prefix}/${secretSegment}`;
  const region = process.env.AWS_REGION || "us-east-1";

  try {
    const profile = process.env.AWS_PROFILE;
    const client = new SecretsManagerClient({
      region,
      ...(profile ? { credentials: fromSSO({ profile }) } : {}),
    });
    const response = await client.send(
      new GetSecretValueCommand({ SecretId: secretName })
    );

    if (!response.SecretString) {
      return null;
    }

    const secret = JSON.parse(response.SecretString) as AwsDbSecret;
    const config: DbConfig = {
      host: secret.host,
      port: typeof secret.port === "string"
        ? parseInt(secret.port, 10)
        : secret.port ?? 3306,
      user: secret.username,
      password: secret.password,
      database: secret.database,
    };

    secretCache.set(cacheKey, config);
    return config;
  } catch (err: unknown) {
    const code = (err as { name?: string }).name;
    const msg = (err as { message?: string }).message;
    // If the secret doesn't exist or AWS isn't configured, fall through to env vars
    const recoverable = [
      "ResourceNotFoundException",
      "CredentialsProviderError",
      "ExpiredTokenException",
      "UnrecognizedClientException",
    ];
    if (code && recoverable.includes(code)) {
      console.warn(
        `AWS Secrets Manager: ${code} — falling back to env vars.`
      );
      return null;
    }
    // Re-throw unexpected errors (show what happened)
    console.error(
      `AWS Secrets Manager error [${code}]: ${msg}`
    );
    throw err;
  }
}

// ─── Env var fallback ───────────────────────────────────────────────

/**
 * Resolve DB config from environment variables (fallback when AWS Secrets
 * Manager is unavailable or not configured).
 *
 * Per-line env vars are checked first, with shared defaults as fallback:
 *   DB_HOST_CARNIVAL / DB_HOST   (default: 127.0.0.1)
 *   DB_PORT_CARNIVAL / DB_PORT   (default: 3306)
 *   DB_USER_CARNIVAL / DB_USER   (default: root)
 *   DB_PASSWORD_CARNIVAL / DB_PASSWORD
 *   DB_NAME_CARNIVAL / DB_NAME
 */
function resolveDbConfigFromEnv(lineId: string): DbConfig | null {
  const suffix = lineId.toUpperCase();

  const database =
    process.env[`DB_NAME_${suffix}`] || process.env.DB_NAME;
  if (!database) {
    return null;
  }

  return {
    host:
      process.env[`DB_HOST_${suffix}`] ||
      process.env.DB_HOST ||
      "127.0.0.1",
    port: parseInt(
      process.env[`DB_PORT_${suffix}`] ||
        process.env.DB_PORT ||
        "3306",
      10
    ),
    user:
      process.env[`DB_USER_${suffix}`] ||
      process.env.DB_USER ||
      "root",
    password:
      process.env[`DB_PASSWORD_${suffix}`] ||
      process.env.DB_PASSWORD ||
      "",
    database,
  };
}

// ─── Public config resolver ─────────────────────────────────────────

/**
 * Resolve DB connection config for a cruise line.
 *
 * @param lineId  CLI line key (e.g. "carnival", "ncl")
 * @param env     Environment: "dev" (default) or "prod"
 *
 * Resolution order:
 *   1. AWS Secrets Manager  (secret: {env}/mysql/{lineId})
 *   2. Per-line env vars    (e.g. DB_HOST_CARNIVAL, DB_NAME_CARNIVAL)
 *   3. Shared env vars      (e.g. DB_HOST, DB_NAME)
 *
 * Throws if no config can be resolved from any source.
 */
export async function resolveDbConfig(
  lineId: string,
  env: string = "dev"
): Promise<DbConfig> {
  // Try AWS Secrets Manager first
  const awsConfig = await fetchSecretConfig(lineId, env);
  if (awsConfig) {
    return awsConfig;
  }

  // Fall back to environment variables
  const envConfig = resolveDbConfigFromEnv(lineId);
  if (envConfig) {
    return envConfig;
  }

  const suffix = lineId.toUpperCase();
  const prefix = process.env.AWS_SECRET_PREFIX || `${env}/mysql`;
  const secretSegment = SECRET_NAME_MAP[lineId.toLowerCase()] ?? lineId;
  throw new Error(
    `No database configured for "${lineId}". ` +
      `Either store credentials in AWS Secrets Manager ` +
      `(secret: "${prefix}/${secretSegment}") ` +
      `or set DB_NAME_${suffix} / DB_NAME environment variable.`
  );
}

/** Create a MySQL connection (read/write, UTC session timezone). */
export async function openMysqlConnection(
  config: DbConfig
): Promise<mysql.Connection> {
  return mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    multipleStatements: false,
    timezone: "+00:00", // DB stores datetimes in UTC
  });
}

/** Load ships: type 0 plus optional Lindblad cruise-entity type (see LINDBLAD_SHIP_ENTITY_TYPE). */
async function loadShips(conn: mysql.Connection, lineId?: string): Promise<DbShip[]> {
  const types = new Set<number>([0]);
  if (lineId === "lindblad") {
    const t = parseInt(process.env.LINDBLAD_SHIP_ENTITY_TYPE ?? "", 10);
    if (Number.isFinite(t) && t !== 0) types.add(t);
  }
  const typeList = [...types];
  const ph = typeList.map(() => "?").join(",");
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT id, title, enabled FROM TopicEntity WHERE type IN (${ph})`,
    typeList
  );
  return rows.map((r) => ({
    id: r.id as number,
    title: r.title as string,
    enabled: r.enabled as number,
  }));
}

/**
 * Load master sailings within a date window.
 * Filters to system-owned records (ownedBy = 0).
 */
async function loadSailings(
  conn: mysql.Connection,
  windowStart: string,
  windowEnd: string
): Promise<DbSailing[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT idTopic, idTopicEntity, title, startDateTime, endDateTime,
            region, startLocation, endLocation, externalID
     FROM Topic
     WHERE ownedBy = 0
       AND startDateTime >= ?
       AND startDateTime <= ?
     ORDER BY startDateTime`,
    [`${windowStart} 00:00:00`, `${windowEnd} 23:59:59`]
  );
  return rows.map((r) => ({
    idTopic: r.idTopic as number,
    idTopicEntity: r.idTopicEntity as number,
    title: r.title as string,
    startDateTime: r.startDateTime as Date,
    endDateTime: r.endDateTime as Date,
    region: (r.region as string) || null,
    startLocation: r.startLocation as string,
    endLocation: r.endLocation as string,
    externalID: (r.externalID as string) || null,
    portCalls: [], // populated separately
  }));
}

/**
 * Load port calls for a set of sailing IDs.
 * Includes land/cruisetour legs with NULL start/end (needed for diff matching).
 * Order by idTopicItem so itinerary sequence is stable when datetimes are NULL.
 */
async function loadPortCalls(
  conn: mysql.Connection,
  topicIds: number[]
): Promise<DbPortCall[]> {
  if (topicIds.length === 0) return [];

  // Build parameterized IN clause
  const placeholders = topicIds.map(() => "?").join(",");
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT idTopicItem, idTopic, title, startDateTime, endDateTime
     FROM TopicItem
     WHERE idTopic IN (${placeholders})
     ORDER BY idTopic, idTopicItem`,
    topicIds
  );
  return rows.map((r) => ({
    idTopicItem: r.idTopicItem as number,
    idTopic: r.idTopic as number,
    title: r.title as string,
    startDateTime: (r.startDateTime as Date) || null,
    endDateTime: (r.endDateTime as Date) || null,
  }));
}

/** Assembled DB data: ships, sailings with port calls attached. */
export interface DbData {
  ships: DbShip[];
  sailings: DbSailing[];
  /** Lookup: TopicEntity.id → DbShip */
  shipById: Map<number, DbShip>;
}

/**
 * Load all DB data needed for the diff within a date window.
 * Returns ships, sailings (with port calls attached), and a ship lookup map.
 */
export async function loadDbData(
  config: DbConfig,
  windowStart: string,
  windowEnd: string,
  lineId?: string
): Promise<DbData> {
  const conn = await openMysqlConnection(config);
  try {
    const ships = await loadShips(conn, lineId);
    const sailings = await loadSailings(conn, windowStart, windowEnd);

    // Build ship lookup
    const shipById = new Map(ships.map((s) => [s.id, s]));

    // Load port calls for all sailings in one batch
    const topicIds = sailings.map((s) => s.idTopic);
    const allPortCalls = await loadPortCalls(conn, topicIds);

    // Group port calls by idTopic and attach to sailings
    const byTopic = new Map<number, DbPortCall[]>();
    for (const pc of allPortCalls) {
      const list = byTopic.get(pc.idTopic) ?? [];
      list.push(pc);
      byTopic.set(pc.idTopic, list);
    }

    for (const sailing of sailings) {
      sailing.portCalls = byTopic.get(sailing.idTopic) ?? [];
    }

    return { ships, sailings, shipById };
  } finally {
    await conn.end();
  }
}

// ─── Apply: write time changes back to DB ───────────────────────────

function logApplyProgress(phase: string, index: number, total: number): void {
  if (
    index === 1 ||
    index === total ||
    total <= 20 ||
    index % 25 === 0
  ) {
    console.log(`[apply:${phase}] ${index}/${total}`);
  }
}

/**
 * Apply sailing time updates to the database.
 *
 * Updates Topic.startDateTime and/or Topic.endDateTime for each sailing
 * identified by its idTopic. Only touches the specific columns that changed.
 *
 * Returns the number of rows actually updated.
 */
export async function applySailingTimeUpdates(
  config: DbConfig,
  updates: SailingTimeUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalUpdated = 0;

  try {
    await conn.beginTransaction();

    for (const update of updates) {
      const setClauses: string[] = [];
      const params: (string | number)[] = [];

      if (update.startDateTime) {
        setClauses.push("startDateTime = ?");
        // Format as MySQL DATETIME string (UTC)
        params.push(formatMySqlDateTime(update.startDateTime));
      }
      if (update.endDateTime) {
        setClauses.push("endDateTime = ?");
        params.push(formatMySqlDateTime(update.endDateTime));
      }
      if (update.startLocation !== undefined) {
        setClauses.push("startLocation = ?");
        params.push(update.startLocation);
      }
      if (update.endLocation !== undefined) {
        setClauses.push("endLocation = ?");
        params.push(update.endLocation);
      }

      if (setClauses.length === 0) continue;

      params.push(update.idTopic);

      const sql = `UPDATE Topic SET ${setClauses.join(", ")} WHERE idTopic = ?`;
      const [result] = await conn.execute(sql, params);
      const affected = (result as mysql.ResultSetHeader).affectedRows;
      totalUpdated += affected;
    }

    await conn.commit();
    return totalUpdated;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Apply port call time updates to the database.
 *
 * Updates TopicItem.startDateTime and/or TopicItem.endDateTime for each port
 * call identified by its idTopicItem. Only touches the specific columns that changed.
 *
 * Returns the number of rows actually updated.
 */
export async function applyPortCallTimeUpdates(
  config: DbConfig,
  updates: PortCallTimeUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalUpdated = 0;

  try {
    await conn.beginTransaction();

    for (const update of updates) {
      const setClauses: string[] = [];
      const params: (string | number)[] = [];

      // undefined = don't touch, null = clear to NULL, Date = set value
      if (update.startDateTime === null) {
        setClauses.push("startDateTime = NULL");
      } else if (update.startDateTime) {
        setClauses.push("startDateTime = ?");
        params.push(formatMySqlDateTime(update.startDateTime));
      }
      if (update.endDateTime === null) {
        setClauses.push("endDateTime = NULL");
      } else if (update.endDateTime) {
        setClauses.push("endDateTime = ?");
        params.push(formatMySqlDateTime(update.endDateTime));
      }

      if (setClauses.length === 0) continue;

      params.push(update.idTopicItem);

      const sql = `UPDATE TopicItem SET ${setClauses.join(", ")} WHERE idTopicItem = ?`;
      const [result] = await conn.execute(sql, params);
      const affected = (result as mysql.ResultSetHeader).affectedRows;
      totalUpdated += affected;
    }

    await conn.commit();
    return totalUpdated;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Apply port call name updates to the database.
 *
 * Updates TopicItem.title for each port call identified by its idTopicItem.
 *
 * Returns the number of rows actually updated.
 */
export async function applyPortCallNameUpdates(
  config: DbConfig,
  updates: PortCallNameUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalUpdated = 0;

  try {
    await conn.beginTransaction();

    for (const update of updates) {
      const sql = `UPDATE TopicItem SET title = ? WHERE idTopicItem = ?`;
      const [result] = await conn.execute(sql, [update.newName, update.idTopicItem]);
      const affected = (result as mysql.ResultSetHeader).affectedRows;
      totalUpdated += affected;
    }

    await conn.commit();
    return totalUpdated;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Rebuild all TopicItem rows for matched sailings that need port sync.
 *
 * For each sailing (Topic):
 *  1) Delete all existing TopicItem rows for the topic
 *  2) Ensure a TopicEntity exists for each port title (create if missing)
 *  3) Insert new TopicItem rows using scraped ports with mapped idTopicEntity
 *
 * Returns the number of sailings fully replaced.
 */
export async function applyPortCallReplacements(
  config: DbConfig,
  updates: PortCallReplacementUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalReplaced = 0;

  try {
    await conn.beginTransaction();

    for (let idx = 0; idx < updates.length; idx++) {
      const update = updates[idx];
      logApplyProgress("ports", idx + 1, updates.length);
      const portEntityType = await resolvePortEntityType(conn, update.idTopic);
      const counters = new Map<string, number>();

      await conn.execute(
        "DELETE FROM TopicItem WHERE idTopic = ?",
        [update.idTopic]
      );

      for (let i = 0; i < update.ports.length; i++) {
        const port = update.ports[i];
        const idTopicEntity = await getOrCreatePortTopicEntity(
          conn,
          portEntityType,
          port.title
        );
        const hasDuplicate = update.ports.some((p, idx) => idx !== i && p.title === port.title);
        const idTag = await resolvePortItemTagId(conn, port.title, hasDuplicate, counters);

        await conn.execute(
          `INSERT INTO TopicItem
             (idTopic, idTopicEntity, title, startDateTime, endDateTime, idTag, completed, created)
           VALUES
             (?, ?, ?, ?, ?, ?, 0, NOW())`,
          [
            update.idTopic,
            idTopicEntity,
            port.title,
            port.startDateTime ? formatMySqlDateTime(port.startDateTime) : null,
            port.endDateTime ? formatMySqlDateTime(port.endDateTime) : null,
            idTag,
          ]
        );
      }

      totalReplaced++;
    }

    await conn.commit();
    return totalReplaced;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Create new master sailings (Topic) and their port calls (TopicItem) from
 * scraped data, following the same TopicEntity/Tag sync style as port rebuilds.
 *
 * Returns number of sailings created.
 */
export async function applyNewSailingCreates(
  config: DbConfig,
  updates: NewSailingCreateUpdate[],
  options?: { shipTopicEntity?: { type: number; defaultTheme: number } }
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalCreated = 0;

  try {
    await conn.beginTransaction();
    const portEntityType = await resolveDefaultPortEntityType(conn);

    for (let idx = 0; idx < updates.length; idx++) {
      const update = updates[idx];
      logApplyProgress("new", idx + 1, updates.length);
      const shipEntityId = await getOrCreateShipTopicEntity(
        conn,
        update.shipName,
        options?.shipTopicEntity
      );

      const [topicInsert] = await conn.execute<mysql.ResultSetHeader>(
        `INSERT INTO Topic
           (ownedBy, idTopicEntity, title, startDateTime, endDateTime, startLocation, endLocation, completed, created, externalID)
         VALUES
           (0, ?, ?, ?, ?, ?, ?, 0, NOW(), ?)`,
        [
          shipEntityId,
          update.title,
          formatMySqlDateTime(update.startDateTime),
          formatMySqlDateTime(update.endDateTime),
          update.startLocation,
          update.endLocation,
          update.externalID ?? null,
        ]
      );

      const idTopic = topicInsert.insertId;
      const counters = new Map<string, number>();

      for (let i = 0; i < update.ports.length; i++) {
        const port = update.ports[i];
        const idTopicEntity = await getOrCreatePortTopicEntity(
          conn,
          portEntityType,
          port.title
        );
        const hasDuplicate = update.ports.some((p, idx) => idx !== i && p.title === port.title);
        const idTag = await resolvePortItemTagId(conn, port.title, hasDuplicate, counters);

        await conn.execute(
          `INSERT INTO TopicItem
             (idTopic, idTopicEntity, title, startDateTime, endDateTime, idTag, completed, created)
           VALUES
             (?, ?, ?, ?, ?, ?, 0, NOW())`,
          [
            idTopic,
            idTopicEntity,
            port.title,
            port.startDateTime ? formatMySqlDateTime(port.startDateTime) : null,
            port.endDateTime ? formatMySqlDateTime(port.endDateTime) : null,
            idTag,
          ]
        );
      }

      totalCreated++;
    }

    await conn.commit();
    return totalCreated;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Delete obsolete sailings from Topic along with their TopicItem rows.
 * Also deletes child/user topics linked via idSourceTopic and their TopicItems.
 *
 * Returns number of master sailings deleted.
 */
export async function applyRemovedSailingDeletes(
  config: DbConfig,
  updates: RemovedSailingDeleteUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalDeleted = 0;

  try {
    await conn.beginTransaction();

    for (let idx = 0; idx < updates.length; idx++) {
      const update = updates[idx];
      logApplyProgress("remove", idx + 1, updates.length);
      const [childRows] = await conn.execute<mysql.RowDataPacket[]>(
        "SELECT idTopic FROM Topic WHERE idSourceTopic = ?",
        [update.idTopic]
      );
      const childTopicIds = childRows.map((r) => r.idTopic as number);

      if (childTopicIds.length > 0) {
        const placeholders = childTopicIds.map(() => "?").join(",");
        await conn.execute(
          `DELETE FROM TopicItem WHERE idTopic IN (${placeholders})`,
          childTopicIds
        );
        await conn.execute(
          `DELETE FROM Topic WHERE idTopic IN (${placeholders})`,
          childTopicIds
        );
      }

      await conn.execute("DELETE FROM TopicItem WHERE idTopic = ?", [update.idTopic]);
      const [result] = await conn.execute<mysql.ResultSetHeader>(
        "DELETE FROM Topic WHERE idTopic = ?",
        [update.idTopic]
      );
      totalDeleted += result.affectedRows;
    }

    await conn.commit();
    return totalDeleted;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/**
 * Apply sailing title updates to the database.
 *
 * Updates Topic.title for each sailing identified by its idTopic.
 * Used when the itinerary name portion of the title has changed.
 *
 * Returns the number of rows actually updated.
 */
export async function applySailingTitleUpdates(
  config: DbConfig,
  updates: SailingTitleUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;

  const conn = await openMysqlConnection(config);
  let totalUpdated = 0;

  try {
    await conn.beginTransaction();

    for (const update of updates) {
      const sql = `UPDATE Topic SET title = ? WHERE idTopic = ?`;
      const [result] = await conn.execute(sql, [update.newTitle, update.idTopic]);
      const affected = (result as mysql.ResultSetHeader).affectedRows;
      totalUpdated += affected;
    }

    await conn.commit();
    return totalUpdated;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

/** Format a JS Date as "YYYY-MM-DD HH:MM:SS" in UTC for MySQL. */
function formatMySqlDateTime(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

async function resolvePortEntityType(
  conn: mysql.Connection,
  idTopic: number
): Promise<number> {
  // Use an existing TopicItem->TopicEntity type from the same topic when possible.
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT te.type
       FROM TopicItem ti
       JOIN TopicEntity te ON te.id = ti.idTopicEntity
      WHERE ti.idTopic = ?
      LIMIT 1`,
    [idTopic]
  );
  if (rows.length > 0 && rows[0].type != null) {
    return rows[0].type as number;
  }

  // Fallback to common convention where ship entities are type=0 and port entities are non-zero.
  const [fallback] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT MIN(type) AS t FROM TopicEntity WHERE type <> 0"
  );
  if (fallback.length > 0 && fallback[0].t != null) {
    return fallback[0].t as number;
  }

  // Last resort; most schemas use 1 for port entities.
  return 1;
}

async function resolveDefaultPortEntityType(
  conn: mysql.Connection
): Promise<number> {
  const [fallback] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT MIN(type) AS t FROM TopicEntity WHERE type <> 0"
  );
  if (fallback.length > 0 && fallback[0].t != null) {
    return fallback[0].t as number;
  }
  return 1;
}

async function getOrCreateShipTopicEntity(
  conn: mysql.Connection,
  shipName: string,
  cruiseShip?: { type: number; defaultTheme: number }
): Promise<number> {
  if (cruiseShip) {
    const [existing] = await conn.execute<mysql.RowDataPacket[]>(
      "SELECT id FROM TopicEntity WHERE type = ? AND title = ? AND defaultTheme = ? LIMIT 1",
      [cruiseShip.type, shipName, cruiseShip.defaultTheme]
    );
    if (existing.length > 0) {
      return existing[0].id as number;
    }
    const [insertResult] = await conn.execute<mysql.ResultSetHeader>(
      "INSERT INTO TopicEntity (type, title, defaultTheme) VALUES (?, ?, ?)",
      [cruiseShip.type, shipName, cruiseShip.defaultTheme]
    );
    return insertResult.insertId;
  }

  const [existing] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT id FROM TopicEntity WHERE type = 0 AND title = ? LIMIT 1",
    [shipName]
  );
  if (existing.length > 0) {
    return existing[0].id as number;
  }

  const [insertResult] = await conn.execute<mysql.ResultSetHeader>(
    "INSERT INTO TopicEntity (type, title) VALUES (0, ?)",
    [shipName]
  );
  return insertResult.insertId;
}

type CachedPortEntity = { id: number; title: string };
const portEntityCacheByType = new Map<number, CachedPortEntity[]>();

async function getPortEntitiesByType(
  conn: mysql.Connection,
  type: number
): Promise<CachedPortEntity[]> {
  const cached = portEntityCacheByType.get(type);
  if (cached) return cached;

  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT id, title FROM TopicEntity WHERE type = ?",
    [type]
  );
  const loaded = rows.map((r) => ({
    id: r.id as number,
    title: r.title as string,
  }));
  portEntityCacheByType.set(type, loaded);
  return loaded;
}

async function getOrCreatePortTopicEntity(
  conn: mysql.Connection,
  type: number,
  title: string
): Promise<number> {
  // Exact title match first.
  const [legacy] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT id FROM TopicEntity WHERE type = ? AND title = ? LIMIT 1",
    [type, title]
  );
  if (legacy.length > 0) {
    return legacy[0].id as number;
  }

  // Reuse equivalent existing entity when format differs.
  const candidates = await getPortEntitiesByType(conn, type);
  const equivalent = candidates.find((c) => portNamesMatch(c.title, title));
  if (equivalent) {
    return equivalent.id;
  }

  const idTag = await getOrCreateBasePortTagId(conn, title);
  const [insertResult] = await conn.execute<mysql.ResultSetHeader>(
    "INSERT INTO TopicEntity (type, title, idTag) VALUES (?, ?, ?)",
    [type, title, idTag]
  );
  candidates.push({ id: insertResult.insertId, title });
  return insertResult.insertId;
}

const TAG_STRIP_CHARS = /["\s'`~!$%^&*()\-_\+=\{\}\[\];:,.<>|\/\\?]/g;
const TAG_RAW_STRIP_CHARS = /["]/g;

function makeTagText(portTitle: string): string {
  return `@@event${portTitle.toLowerCase().replace(TAG_STRIP_CHARS, "").trim()}`;
}

function makeTagRaw(portTitle: string): string {
  return `@@event-${portTitle.replace(TAG_RAW_STRIP_CHARS, "").trim()}`;
}

async function getOrCreateTagId(
  conn: mysql.Connection,
  tagText: string,
  tagRaw: string
): Promise<number> {
  const [existing] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT idTag FROM Tags WHERE tagType = 'Tag' AND tagText = ? LIMIT 1",
    [tagText]
  );
  if (existing.length > 0) {
    return existing[0].idTag as number;
  }

  const [insertResult] = await conn.execute<mysql.ResultSetHeader>(
    "INSERT INTO Tags (tagType, tagText, tagRaw, createdBy, created) VALUES ('Tag', ?, ?, 0, NOW())",
    [tagText, tagRaw]
  );
  return insertResult.insertId;
}

async function resolvePortItemTagId(
  conn: mysql.Connection,
  portTitle: string,
  hasDuplicate: boolean,
  counters: Map<string, number>
): Promise<number | null> {
  const baseText = makeTagText(portTitle);
  const baseRaw = makeTagRaw(portTitle);

  // Keep PHP behavior: non-duplicate rows use NULL idTag.
  if (!hasDuplicate) {
    return null;
  }

  const next = (counters.get(portTitle) ?? 0) + 1;
  counters.set(portTitle, next);
  const tagText = `${baseText}${next}`;
  const tagRaw = `${baseRaw}${next}`;
  return getOrCreateTagId(conn, tagText, tagRaw);
}

async function getOrCreateBasePortTagId(
  conn: mysql.Connection,
  portTitle: string
): Promise<number> {
  const tagText = makeTagText(portTitle);
  const tagRaw = makeTagRaw(portTitle);
  return getOrCreateTagId(conn, tagText, tagRaw);
}
