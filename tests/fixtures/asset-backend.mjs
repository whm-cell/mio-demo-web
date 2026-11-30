// Integration fixture: actual Mio domain handlers + services + isolated PostgreSQL schema.
// Authentication and COS are local protocol fixtures; no supplier or business database is used.
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { parseEnv } from "node:util";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAudioFixture, fixturePng } from "./audio-backend.mjs";
import { createFixtureVideo } from "./video-assets.mjs";
import { createFixtureMaterials } from "./material-assets.mjs";

const backend = new URL("../../../mio/", import.meta.url);
const require = createRequire(new URL("package.json", backend));
const { Pool } = require("pg");
const load = (path) => import(new URL(path, backend));

export async function createAssetBackend({
  deletionsEnabled = false,
  videoEnabled = false,
  recycleEnabled = false,
  materialsEnabled = false,
} = {}) {
  let regressionUrl = process.env.MIO_TEST_DATABASE_URL;
  if (!regressionUrl)
    regressionUrl = parseEnv(
      await readFile(new URL(".env", backend), "utf8"),
    ).MIO_TEST_DATABASE_URL;
  if (!regressionUrl || !new URL(regressionUrl).pathname.endsWith("_test"))
    throw new Error("Dedicated *_test database required");
  const { authDatabase } = await load("tests/support/auth-database.ts");
  const previous = process.env.MIO_TEST_DATABASE_URL;
  process.env.MIO_TEST_DATABASE_URL = regressionUrl;
  let database;
  try {
    database = await authDatabase();
  } finally {
    if (previous === undefined) delete process.env.MIO_TEST_DATABASE_URL;
    else process.env.MIO_TEST_DATABASE_URL = previous;
  }
  const pool = new Pool({ connectionString: database.url });
  const audio = createAudioFixture(),
    media = new Map(),
    tokens = new Map();
  const resources = [];
  const owner = "fixture-user",
    secret = "isolated-frontend-asset-test-secret";
  let origin, handlers, video, materials;
  const send = (res, status, body) => {
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(body));
  };
  const identity = async (headers) =>
    headers.get("cookie")?.includes("fixture-session=audio")
      ? { userId: owner, sessionId: "fixture-session" }
      : null;
  function signed(key) {
    const token = randomUUID();
    tokens.set(token, key);
    return `${origin}/object/${token}`;
  }
  const objects = {
    uploadUrl: (key) => signed(key),
    downloadUrl: (key) => signed(key),
    materialUrl: (key) => signed(key),
    downloadTicket: (key) => ({
      downloadUrl: signed(key),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    }),
    head: async (key) => {
      const bytes = media.get(key);
      if (!bytes) throw new Error("not found");
      return {
        size: bytes.length,
        etag: createHash("sha256").update(bytes).digest("hex"),
      };
    },
    readMedia: async (key) => media.get(key),
    readImage: async (key) => media.get(key),
    copy: async (source, target, etag, acl) => {
      if (acl !== "private") throw new Error("private ACL required");
      const current = await objects.head(source);
      if (current.etag !== etag) throw new Error("source changed");
      media.set(target, Buffer.from(media.get(source)));
    },
    delete: async () => {
      throw new Error("Fixture never deletes media");
    },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    try {
      if (url.pathname.startsWith("/object/")) {
        res.setHeader("access-control-allow-origin", req.headers.origin || "*");
        res.setHeader("access-control-allow-methods", "GET, PUT, OPTIONS");
        res.setHeader(
          "access-control-allow-headers",
          "content-type,x-cos-acl,range",
        );
        res.setHeader("access-control-expose-headers", "content-range");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const key = tokens.get(url.pathname.slice(8));
        if (!key)
          return send(res, 403, { error: { code: "SIGNATURE_INVALID" } });
        if (req.method === "PUT") {
          if (req.headers["x-cos-acl"] !== "private")
            return send(res, 400, { error: { code: "ACL_REQUIRED" } });
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          media.set(key, Buffer.concat(chunks));
          res.writeHead(200);
          res.end();
          return;
        }
        const bytes = media.get(key);
        if (!bytes)
          return send(res, 404, { error: { code: "OBJECT_NOT_FOUND" } });
        if (req.headers.range) {
          const match = /^bytes=(\d+)-$/.exec(req.headers.range);
          const start = match ? Number(match[1]) : NaN;
          if (
            !Number.isSafeInteger(start) ||
            start < 0 ||
            start >= bytes.length
          ) {
            res.writeHead(416, { "content-range": `bytes */${bytes.length}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            "content-type": "application/octet-stream",
            "content-length": bytes.length - start,
            "content-range": `bytes ${start}-${bytes.length - 1}/${bytes.length}`,
          });
          res.end(bytes.subarray(start));
          return;
        }
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": bytes.length,
        });
        res.end(bytes);
        return;
      }
      if (
        [
          "/api/v1/asset-library/capabilities",
          "/api/v1/asset-history/deletions",
          "/api/v1/personal-library/deletions",
        ].includes(url.pathname)
      )
        return handlers.deletions(req, res);
      if (url.pathname === "/api/v1/asset-history")
        return handlers.history(req, res);
      if (
        video &&
        (url.pathname.startsWith("/api/v1/compute/videos") ||
          url.pathname.startsWith("/api/v1/compute/video-capabilities/"))
      )
        return video.handler(req, res);
      if (
        video &&
        url.pathname === "/api/v1/providers/onelink/models" &&
        url.searchParams.get("category") === "video"
      ) {
        if (
          !(await identity(new Headers({ cookie: req.headers.cookie || "" })))
        )
          return send(res, 401, { error: { code: "UNAUTHORIZED" } });
        return send(res, 200, { items: [video.model] });
      }
      if (url.pathname.startsWith("/api/v1/personal-library/"))
        return handlers.personal(req, res);
      if (url.pathname.startsWith("/api/v1/downloads/"))
        return handlers.downloads(req, res);
      if (
        ["/api/v1/recycle-bin/purges", "/api/v1/recycle-bin/empty"].includes(
          url.pathname,
        ) ||
        url.pathname.startsWith("/api/v1/operations/")
      )
        return handlers.lifecycle(req, res);
      if (url.pathname.startsWith("/api/v1/recycle-bin"))
        return handlers.recycle(req, res);
      if (
        url.pathname.startsWith("/api/v1/canvases") ||
        url.pathname.startsWith("/api/v1/canvas-project")
      )
        return handlers.canvas(req, res);
      if (materials && url.pathname.startsWith("/api/v1/materials/"))
        return materials.handler(req, res);
      if (url.pathname === "/api/v1/materials/groups" && req.method === "GET")
        return send(res, 200, { items: [], nextCursor: null });
      audio.server.emit("request", req, res);
    } catch {
      if (!res.headersSent)
        send(res, 503, { error: { code: "FIXTURE_UNAVAILABLE" } });
      else res.destroy();
    }
  });
  async function close() {
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    for (const resource of resources.reverse()) await resource.close();
    await audio.close();
    await pool.end();
    await database.close();
  }
  try {
    for (const [path, name] of [
      ["src/assets/schema.ts", "assetSchemaSQL"],
      ["src/asset-library/schema.ts", "assetLibrarySchemaSQL"],
      ["src/asset-library/personal-schema.ts", "personalLibrarySchemaSQL"],
      ["src/canvas/schema.ts", "canvasSchemaSQL"],
    ])
      await pool.query((await load(path))[name]);
    await audio.listen();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = `http://127.0.0.1:${server.address().port}`;
    if (materialsEnabled) {
      materials = await createFixtureMaterials({
        pool,
        databaseURL: database.url,
        identity,
        origin,
      });
      resources.push(materials);
    }
    if (videoEnabled) {
      video = await createFixtureVideo({
        pool,
        databaseURL: database.url,
        objects,
        identity,
        origin,
        materials,
      });
      resources.push(video);
    }
    const history = await (
      await load("src/asset-library/history.ts")
    ).createHistoryStore(database.url, secret, objects);
    resources.push(history);
    const personal = await (
      await load("src/asset-library/personal-folders.ts")
    ).createPersonalFolders(database.url, secret, deletionsEnabled);
    resources.push(personal);
    const uploads = await (
      await load("src/asset-library/personal-uploads.ts")
    ).createPersonalUploads(database.url, objects);
    resources.push(uploads);
    const downloads = await (
      await load("src/asset-library/downloads.ts")
    ).createLibraryDownloads(database.url, objects, true);
    resources.push(downloads);
    const canvas = await (
      await load("src/canvas/store.ts")
    ).createCanvasProjects(database.url, secret, objects);
    resources.push(canvas);
    const lifecycle = await (
      await load("src/asset-library/recycle-lifecycle.ts")
    ).createRecycleLifecycle(database.url, true, recycleEnabled);
    resources.push(lifecycle);
    if (recycleEnabled) lifecycle.start();
    handlers = {
      lifecycle: (
        await load("src/asset-library/recycle-lifecycle-http.ts")
      ).createRecycleLifecycleHandler(lifecycle, identity, [origin]),
      deletions: (
        await load("src/asset-library/deletion-http.ts")
      ).createLibraryDeletionHandler(
        history,
        personal,
        identity,
        [origin],
        deletionsEnabled,
        recycleEnabled,
      ),
      history: (await load("src/asset-library/http.ts")).createHistoryHandler(
        history,
        identity,
        [origin],
      ),
      personal: (
        await load("src/asset-library/personal-http.ts")
      ).createPersonalFolderHandler(personal, identity, [origin], uploads),
      downloads: (
        await load("src/asset-library/downloads-http.ts")
      ).createDownloadHandler(downloads, identity, [origin]),
      recycle: (
        await load("src/asset-library/recycle-http.ts")
      ).createRecycleHandler(history, identity, [origin]),
      canvas: (await load("src/canvas/http.ts")).createCanvasHandler(
        canvas,
        identity,
        [origin],
      ),
    };
    const folder = await personal.create(owner, randomUUID(), null, "灵感素材");
    async function seed(filename, bytes, contentType, generated = false) {
      const ticket = (
        await uploads.create(owner, randomUUID(), folder.folderId, [
          { filename, contentType, size: bytes.length },
        ])
      ).items[0];
      media.set(tokens.get(new URL(ticket.uploadUrl).pathname.slice(8)), bytes);
      const done = await uploads.complete(owner, ticket.uploadId);
      if (generated) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await (
            await load("src/asset-library/store.ts")
          ).registerLibraryOutput(client, {
            ownerId: owner,
            sourceKind: "fixture-output",
            businessTaskId: randomUUID(),
            outputIndex: 0,
            assetId: ticket.assetId,
            completedAt: new Date("2026-11-29T10:30:00Z"),
            displayName: filename,
            mediaType: contentType.split("/")[0],
            sourceSnapshot: { sourceName: "隔离测试产物" },
          });
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }
      return done.item;
    }
    await seed("晨光.png", fixturePng, "image/png", true);
    await seed(
      "叙述配音.mp3",
      Buffer.from([0xff, 0xfb, 0x90, 0x00, ...new Array(500).fill(0)]),
      "audio/mpeg",
      true,
    );
    // Existing frozen history batch, matching the current backend's restore-only release.
    const hidden = await seed("待恢复.png", fixturePng, "image/png", true);
    const historyId = (
      await pool.query("SELECT id FROM mio_library_history WHERE asset_id=$1", [
        hidden.assetId,
      ])
    ).rows[0].id;
    await pool.query(
      "UPDATE mio_library_history SET deleted_at=clock_timestamp()-interval '1 day' WHERE id=$1",
      [historyId],
    );
    await pool.query(
      "INSERT INTO mio_library_recycle_batches(id,owner_id,history_id,state,deleted_at,expires_at) SELECT $1,owner_id,id,'open',deleted_at,deleted_at+interval '30 days' FROM mio_library_history WHERE id=$2",
      [randomUUID(), historyId],
    );
    return {
      origin,
      pool,
      close,
      folderId: folder.folderId,
      database,
      media,
      videoModelRef: video?.modelRef,
      materials,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const fixture = await createAssetBackend({
    deletionsEnabled: process.argv.includes("--enable-deletions"),
    recycleEnabled: process.argv.includes("--enable-recycle"),
    videoEnabled: process.argv.includes("--video-inputs"),
  });
  console.log(
    JSON.stringify({
      status: "asset_fixture_ready",
      origin: fixture.origin,
      folderId: fixture.folderId,
    }),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(
      signal,
      () => void fixture.close().then(() => process.exit(0)),
    );
}
