import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createAssetBackend } from "./fixtures/asset-backend.mjs";
import { createDomFixture } from "./fixtures/dom.mjs";
import { createAssetLibrary } from "../public/asset-library.js";
import { assetApi } from "../public/asset-api.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(condition) {
  const end = Date.now() + 5000;
  while (!condition() && Date.now() < end) await tick();
  assert.ok(condition(), "expected material UI operation completed");
}

test("material UI drives actual HTTP/PG rename, local removal and confirmed vendor-group deletion", async () => {
  const fixture = await createAssetBackend({ materialsEnabled: true }),
    original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options = {}) => {
    const url = new URL(path, fixture.origin);
    assert.equal(url.origin, fixture.origin);
    const response = await original(url, {
      ...options,
      headers: {
        ...Object.fromEntries(new Headers(options.headers)),
        cookie: "fixture-session=audio",
        origin: fixture.origin,
      },
    });
    calls.push({
      path: url.pathname,
      method: options.method,
      status: response.status,
    });
    return response;
  };
  let controller;
  try {
    const created = await assetApi.createGroup({
      requestId: randomUUID(),
      type: "aigc",
      name: "本地认证组",
    });
    assert.equal(created.operation.state, "succeeded");
    const group = created.group;
    const dbGroup = (
      await fixture.pool.query(
        "SELECT * FROM mio_material_groups WHERE id=$1",
        [group.groupId],
      )
    ).rows[0];
    const source = (
      await fixture.pool.query(
        "SELECT id FROM mio_assets WHERE owner_id='fixture-user' AND state='ready' ORDER BY id LIMIT 1",
      )
    ).rows[0].id;
    const materialId = randomUUID();
    await fixture.pool.query(
      `INSERT INTO mio_materials(id,owner_id,provider_type,group_id,source_asset_id,upstream_asset_id,asset_type,name,state,registration_credential_version)
       VALUES($1,'fixture-user','onelink',$2,$3,'asset-00000000000001-abcde','image','保留原件','active',1)`,
      [materialId, group.groupId, source],
    );
    const beforeMedia = (
      await fixture.pool.query("SELECT * FROM mio_assets ORDER BY id")
    ).rows;
    const dom = createDomFixture(),
      doc = dom.document;
    controller = createAssetLibrary({ document: doc });
    controller.setContext({
      userId: "fixture-user",
      sessionId: "audio",
      mode: "dev",
    });
    controller.activate(true, "seedance");
    await until(
      () => !controller.state.loading && controller.state.items.length === 1,
    );
    const button = (name) =>
      doc
        .getElementById("assetGrid")
        .querySelectorAll("button")
        .find((b) => b.textContent === name);
    await button("修改组名").click();
    doc.getElementById("assetDialogBody").querySelector("input").value =
      "已改名认证组";
    await doc.getElementById("assetDialogAccept").click();
    await until(
      () =>
        !controller.state.busy &&
        controller.state.items[0]?.name === "已改名认证组",
    );
    assert.equal(
      fixture.materials.groups.get(dbGroup.upstream_group_id),
      "已改名认证组",
    );
    // The real service rejects local deletion of a nonempty group; UI keeps it available.
    await button("删除素材组").click();
    await doc.getElementById("assetDialogAccept").click();
    await until(
      () =>
        !controller.state.busy &&
        calls.some((c) => c.path.endsWith("/delete") && c.status === 409),
    );
    assert.match(doc.getElementById("assetStatus").textContent, /仍有成员/);
    assert.equal(
      fixture.materials.calls.filter((c) => c.action.startsWith("Delete"))
        .length,
      0,
    );
    controller.activate(true, "seedance", group.groupId);
    await until(
      () =>
        !controller.state.loading &&
        controller.state.items[0]?.materialId === materialId,
    );
    await button("删除认证素材").click();
    await doc.getElementById("assetDialogAccept").click();
    await until(
      () => !controller.state.busy && controller.state.items.length === 0,
    );
    assert.equal(
      (
        await fixture.pool.query(
          "SELECT state FROM mio_materials WHERE id=$1",
          [materialId],
        )
      ).rows[0].state,
      "deleted",
    );
    assert.equal(
      fixture.materials.calls.filter((c) => c.action.startsWith("Delete"))
        .length,
      0,
    );
    controller.activate(true, "seedance");
    await until(
      () => !controller.state.loading && controller.state.items.length === 1,
    );
    await button("删除素材组").click();
    const body = doc.getElementById("assetDialogBody"),
      scope = body.querySelector("select"),
      check = body.querySelector("input");
    scope.value = "upstream";
    await scope.dispatch("change");
    check.checked = true;
    await check.dispatch("change");
    await doc.getElementById("assetDialogAccept").click();
    await until(
      () =>
        !controller.state.busy &&
        controller.state.operations.some((o) => o.state === "succeeded"),
    );
    assert.equal(controller.state.items.length, 0);
    assert.equal(
      (
        await fixture.pool.query(
          "SELECT state FROM mio_material_groups WHERE id=$1",
          [group.groupId],
        )
      ).rows[0].state,
      "deleted",
    );
    assert.equal(
      fixture.materials.calls.filter((c) => c.action === "DeleteAssetGroup")
        .length,
      1,
    );
    assert.equal(
      fixture.materials.groups.has(dbGroup.upstream_group_id),
      false,
    );
    assert.deepEqual(
      (await fixture.pool.query("SELECT * FROM mio_assets ORDER BY id")).rows,
      beforeMedia,
    );
    assert.doesNotMatch(
      JSON.stringify(controller.state),
      /group-0|asset-0|upstream_|synthetic-material/,
    );
  } finally {
    controller?.activate(false);
    globalThis.fetch = original;
    await fixture.close();
  }
});
