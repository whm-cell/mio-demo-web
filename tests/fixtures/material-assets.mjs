// Genuine material HTTP/domain/store with isolated PG and an in-memory vendor transport.
import { randomUUID } from "node:crypto";
const backend = new URL("../../../mio/", import.meta.url);
const load = (path) => import(new URL(path, backend));

export async function createFixtureMaterials({
  pool,
  databaseURL,
  identity,
  origin,
}) {
  await pool.query((await load("src/materials/schema.ts")).materialSchemaSQL);
  const providerConfigId = randomUUID(),
    calls = [],
    groups = new Map();
  const credentials = {
    snapshotAccount: async () => ({ providerConfigId, credentialVersion: 1 }),
    openAccountSnapshot: () => "synthetic-material-fixture-key",
  };
  let sequence = 0;
  const upstream = (
    await load("src/integrations/onelink/materials.ts")
  ).createMaterialUpstream(async (url, options) => {
    const action = new URL(url).searchParams.get("Action"),
      body = JSON.parse(options.body);
    calls.push({ action, body });
    let result = {},
      missing = false;
    if (action === "CreateAssetGroup") {
      const id = `group-${String(++sequence).padStart(14, "0")}-abcde`;
      groups.set(id, body.Name);
      result = { Id: id };
    } else if (action === "GetAssetGroup") {
      missing = !groups.has(body.Id);
      result = { Id: body.Id, Name: groups.get(body.Id) };
    } else if (action === "GetAsset") {
      result = {
        Id: body.Id,
        GroupId: [...groups.keys()][0],
        Status: "Active",
        AssetType: "Image",
        Name: "认证图片",
      };
    } else if (action === "UpdateAssetGroup") {
      groups.set(body.Id, body.Name);
      result = { Id: body.Id };
    } else if (action === "DeleteAssetGroup") {
      groups.delete(body.Id);
      result = { Id: body.Id };
    } else if (action === "DeleteAsset") {
      result = {};
    } else throw new Error("Unexpected synthetic vendor action " + action);
    return Response.json(
      {
        ResponseMetadata: {
          Action: action,
          Version: "2024-01-01",
          Service: "ark",
          ...(missing ? { Error: { Code: "ResourceNotFound" } } : {}),
        },
        ...(missing ? {} : { Result: result }),
      },
      { status: missing ? 404 : 200 },
    );
  });
  const store = await (
    await load("src/materials/store.ts")
  ).createMaterialStore(databaseURL);
  const service = (
    await load("src/materials/service.ts")
  ).createMaterialService(store, credentials, upstream);
  const handler = (await load("src/materials/http.ts")).createMaterialHandler(
    service,
    identity,
    [origin],
  );
  return {
    handler,
    calls,
    groups,
    service,
    providerConfigId,
    close: () => service.close(),
  };
}
