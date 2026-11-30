import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssetBackend } from "./fixtures/asset-backend.mjs";
import { assetApi, putPersonalFile } from "../public/asset-api.js";
import { streamAssetZip } from "../public/asset-downloads.js";
import { createAssetLibrary } from "../public/asset-library.js";
import { createAssetPicker } from "../public/asset-picker.js";
import { createDomFixture } from "./fixtures/dom.mjs";
import { appendVideoAssetField } from "../public/video-assets.js";
import { getAssetPicker } from "../public/asset-picker.js";
import {
  createVideoJob,
  getVideoCapabilities,
  getVideoJob,
} from "../public/api.js";

async function loaded(picker) {
  const until = Date.now() + 5000;
  while (picker.state.loading && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(picker.state.loading, false, "picker request completed");
}

test("frontend clients and same-origin proxy drive real PG asset services, private bytes, canvas references and recycle restore", async () => {
  const fixture = await createAssetBackend({
      deletionsEnabled: true,
      recycleEnabled: true,
      videoEnabled: true,
    }),
    originalFetch = globalThis.fetch;
  let proxy,
    base,
    cookie = "";
  let recycleController;
  const directory = await mkdtemp(join(tmpdir(), "mio-assets-integration-"));
  try {
    proxy = spawn(process.execPath, ["server.mjs", "--mode", "dev"], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, DEMO_PORT: "0", MIO_DEV_ORIGIN: fixture.origin },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(new Error("proxy startup timeout")),
        10000,
      );
      proxy.once("exit", () => reject(new Error("proxy exited")));
      proxy.stdout.on("data", (chunk) => {
        output += chunk;
        for (const line of output.split("\n"))
          try {
            const value = JSON.parse(line);
            if (value.status === "demo_ready") {
              base = value.url;
              clearTimeout(timer);
              resolve();
            }
          } catch {}
      });
    });
    globalThis.fetch = (path, options = {}) => {
      const target = new URL(path, base);
      return originalFetch(target, {
        ...options,
        headers: {
          ...Object.fromEntries(new Headers(options.headers)),
          ...(target.origin === base ? { cookie, origin: base } : {}),
        },
      });
    };
    const login = await fetch("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "audio@example.test",
        password: "synthetic-test-password",
      }),
    });
    cookie = login.headers.getSetCookie()[0].split(";")[0];
    assert.deepEqual((await assetApi.capabilities()).deletions, {
      history: true,
      personal: true,
      disabledReason: null,
    });
    const first = await assetApi.history({ limit: 30 });
    assert.equal(first.items.length, 2);
    assert.ok(first.items.every((item) => item.completedAt));
    const png = first.items.find((item) => item.mediaType === "image"),
      source = { kind: "generation_history", historyId: png.historyId };
    const save = { requestId: randomUUID(), folderId: null, sources: [source] };
    const saved = await assetApi.save(save),
      replay = await assetApi.save(save);
    assert.deepEqual(saved, replay);
    const independent = await assetApi.save({
      ...save,
      requestId: randomUUID(),
    });
    assert.notEqual(
      saved.items[0].libraryItemId,
      independent.items[0].libraryItemId,
    );
    assert.equal(saved.items[0].assetId, independent.items[0].assetId);
    const renamed = await assetApi.rename(saved.items[0], "独立中文.png");
    const found = await assetApi.search({ q: "独立中文" });
    assert.equal(found.items[0].libraryItemId, renamed.libraryItemId);
    const folder = await assetApi.createFolder({
      requestId: randomUUID(),
      parentId: null,
      name: "归档",
    });
    await assetApi.transfer("move", {
      requestId: randomUUID(),
      targetFolderId: folder.folderId,
      items: [
        {
          kind: "file",
          libraryItemId: renamed.libraryItemId,
          revision: renamed.revision,
        },
      ],
    });
    const moved = await assetApi.nodes({ folderId: folder.folderId });
    assert.equal(moved.items[0].libraryItemId, renamed.libraryItemId);
    const located = await assetApi.location(renamed.libraryItemId, {
      limit: 1,
    });
    assert.equal(located.locatedItemId, renamed.libraryItemId);
    assert.equal(located.folder.folderId, folder.folderId);
    assert.equal(located.items[0].libraryItemId, renamed.libraryItemId);
    assert.deepEqual(
      located.breadcrumbs.map((row) => row.name),
      ["归档"],
    );
    const beforePick = (
      await fixture.pool.query(
        "SELECT * FROM mio_library_references ORDER BY id",
      )
    ).rows;
    const dom = createDomFixture();
    const picker = createAssetPicker({ document: dom.document });
    picker.setContext({
      userId: "fixture-user",
      sessionId: "fixture-session",
      mode: "dev",
    });
    const selection = picker.open({ max: 2, mediaTypes: ["image"] });
    await loaded(picker);
    assert.equal(picker.state.items[0].historyId, png.historyId);
    let check = dom.document
      .getElementById("assetPickerGrid")
      .querySelectorAll("input")[0];
    check.checked = true;
    await check.dispatch("change");
    await dom.document.getElementById("assetPickerLibrary").click();
    await loaded(picker);
    dom.document.getElementById("assetPickerSearchInput").value = "独立中文";
    await dom.document.getElementById("assetPickerSearch").dispatch("submit");
    await loaded(picker);
    assert.equal(picker.state.items[0].libraryItemId, renamed.libraryItemId);
    check = dom.document
      .getElementById("assetPickerGrid")
      .querySelectorAll("input")[0];
    check.checked = true;
    await check.dispatch("change");
    await dom.document.getElementById("assetPickerAccept").click();
    const picked = await selection;
    assert.deepEqual(
      picked.map((item) => item.source),
      [
        source,
        { kind: "personal_library", libraryItemId: renamed.libraryItemId },
      ],
    );
    assert.ok(
      picked.every(
        (item) =>
          item.assetId === png.assetId && item.contentType === "image/png",
      ),
    );
    assert.deepEqual(
      (
        await fixture.pool.query(
          "SELECT * FROM mio_library_references ORDER BY id",
        )
      ).rows,
      beforePick,
    );
    const videoCaps = await getVideoCapabilities(fixture.videoModelRef);
    const videoDom = createDomFixture(),
      videoDoc = videoDom.document;
    const videoPicker = getAssetPicker(videoDoc);
    videoPicker.setContext({
      userId: "fixture-user",
      sessionId: "fixture-session",
      mode: "dev",
    });
    const videoContainer = videoDoc.createElement("div");
    const videoField = appendVideoAssetField({
      container: videoContainer,
      document: videoDoc,
      key: "references",
      mode: "full",
      parameters: videoCaps.modes.find((row) => row.mode === "full").parameters,
      onError: (error) => assert.fail(error),
    });
    videoContainer.children[0].isConnected = true;
    for (const text of ["选择图片", "选择音频"]) {
      await videoContainer
        .querySelectorAll("button")
        .find((button) => button.textContent === text)
        .click();
      await loaded(videoPicker);
      const check = videoDoc
        .getElementById("assetPickerGrid")
        .querySelectorAll("input")[0];
      check.checked = true;
      await check.dispatch("change");
      await videoDoc.getElementById("assetPickerAccept").click();
      const deadline = Date.now() + 5000;
      while (videoPicker.state.open && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(videoPicker.state.open, false);
    }
    assert.deepEqual(
      (
        await fixture.pool.query(
          "SELECT * FROM mio_library_references ORDER BY id",
        )
      ).rows,
      beforePick,
    );
    const videoInput = {
      requestId: randomUUID(),
      modelRef: fixture.videoModelRef,
      expectedCapabilitiesVersion: videoCaps.capabilitiesVersion,
      parameters: {
        mode: "full",
        prompt: "参考晨光与配音",
        references: videoField.read(),
      },
    };
    const videoJob = await createVideoJob(videoInput);
    assert.equal(videoJob.state, "accepted");
    assert.deepEqual(
      videoJob.effectiveParameters.references,
      videoInput.parameters.references,
    );
    assert.deepEqual(await createVideoJob(videoInput), videoJob);
    assert.equal((await getVideoJob(videoJob.id)).id, videoJob.id);
    const videoHolds = (
      await fixture.pool.query(
        "SELECT asset_id,position_key FROM mio_library_references WHERE consumer_kind='video-generation-task' AND resource_id=$1 ORDER BY position_key",
        [videoJob.id],
      )
    ).rows;
    assert.deepEqual(
      videoHolds.map((row) => row.asset_id),
      videoInput.parameters.references.map((row) => row.assetId),
    );
    assert.deepEqual(
      videoHolds.map((row) => row.position_key),
      ["input:0", "input:1"],
    );
    await assert.rejects(
      createVideoJob({
        ...videoInput,
        requestId: randomUUID(),
        parameters: {
          ...videoInput.parameters,
          references: [
            { ...videoInput.parameters.references[0], role: "wrong-role" },
          ],
        },
      }),
      (error) => error.status === 400,
    );
    const content = await readFile(
      new URL("./fixtures/sample.png", import.meta.url),
    );
    const files = [
      { filename: "上传.png", contentType: "image/png", size: content.length },
    ];
    const ticket = (
      await assetApi.uploads({
        requestId: randomUUID(),
        folderId: folder.folderId,
        files,
      })
    ).items[0];
    await putPersonalFile(
      ticket,
      new File([content], "上传.png", { type: "image/png" }),
    );
    const completed = await assetApi.complete(ticket.uploadId);
    assert.equal(completed.state, "completed");
    assert.deepEqual(await assetApi.complete(ticket.uploadId), completed);
    const manifest = await assetApi.manifest([
      { kind: "personal_folder", folderId: folder.folderId },
      {
        kind: "personal_library",
        libraryItemId: independent.items[0].libraryItemId,
      },
    ]);
    assert.equal(manifest.fileCount, 3);
    const chunks = [];
    let closed = false,
      interrupted = false,
      resumed = false;
    await streamAssetZip({
      manifest,
      resolve: assetApi.resolve,
      fetchFile: async (url, options) => {
        const response = await fetch(url, options);
        if (options.headers?.Range) {
          resumed = true;
          return response;
        }
        if (interrupted) return response;
        interrupted = true;
        const reader = response.body.getReader();
        let sent = false;
        return new Response(
          new ReadableStream({
            async pull(controller) {
              if (sent) {
                await reader.cancel();
                controller.error(
                  new TypeError("simulated connection interruption"),
                );
                return;
              }
              const { value, done } = await reader.read();
              assert.equal(done, false);
              assert.ok(value.length > 8);
              sent = true;
              controller.enqueue(value.subarray(0, 8));
            },
          }),
          { status: response.status, headers: response.headers },
        );
      },
      writable: {
        write: async (bytes) => chunks.push(Buffer.from(bytes)),
        close: async () => {
          closed = true;
        },
        abort: async () => assert.fail("valid ZIP must not abort"),
      },
    });
    assert.equal(closed, true);
    assert.equal(resumed, true);
    const zip = join(directory, "actual-services.zip");
    await writeFile(zip, Buffer.concat(chunks));
    const extracted = JSON.parse(
      execFileSync(
        "python3",
        [
          "-c",
          "import zipfile,hashlib,json,sys; z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.is_dir()}))",
          zip,
        ],
        { encoding: "utf8" },
      ),
    );
    for (const item of manifest.files)
      assert.equal(extracted[item.path], item.sha256);
    const canvasInput = {
      requestId: randomUUID(),
      projectName: "导入画布",
      sources: picked.map((item) => item.source),
    };
    const projectInput = { requestId: randomUUID(), name: "空白项目" };
    const newProject = await assetApi.createCanvasProject(projectInput);
    assert.deepEqual(
      await assetApi.createCanvasProject(projectInput),
      newProject,
    );
    const blank = await assetApi.canvas(newProject.firstCanvasId);
    assert.deepEqual(blank.document.records, []);
    const secondInput = {
      requestId: randomUUID(),
      projectId: newProject.projectId,
      title: "第二张",
    };
    const second = await assetApi.createCanvas(secondInput);
    assert.deepEqual(await assetApi.createCanvas(secondInput), second);
    assert.ok(
      (
        await assetApi.projectCanvases({ projectId: newProject.projectId })
      ).items.some((item) => item.id === second.id),
    );
    const imported = await assetApi.importCanvas(canvasInput);
    assert.equal(imported.inputToNode.length, 2);
    assert.deepEqual(await assetApi.importCanvas(canvasInput), imported);
    const actualCanvas = await assetApi.canvas(imported.canvasId);
    assert.equal(actualCanvas.document.records.length, 2);
    const renameCanvas = {
      requestId: randomUUID(),
      baseRevision: actualCanvas.revision,
      title: "新画布名",
    };
    const renamedCanvas = await assetApi.saveCanvas(
      imported.canvasId,
      renameCanvas,
    );
    assert.equal(renamedCanvas.title, "新画布名");
    assert.deepEqual(
      await assetApi.saveCanvas(imported.canvasId, renameCanvas),
      renamedCanvas,
    );
    await assert.rejects(
      assetApi.saveCanvas(imported.canvasId, {
        ...renameCanvas,
        requestId: randomUUID(),
      }),
      (error) => error.code === "REVISION_CONFLICT",
    );
    assert.equal((await assetApi.canvas(imported.canvasId)).title, "新画布名");
    const updatedDocument = structuredClone(actualCanvas.document);
    updatedDocument.records[0].props.label = "修改后的节点";
    const nodeSave = {
      requestId: randomUUID(),
      baseRevision: renamedCanvas.revision,
      document: updatedDocument,
    };
    await assetApi.saveCanvas(imported.canvasId, nodeSave);
    assert.deepEqual(
      (await assetApi.canvas(imported.canvasId)).document,
      updatedDocument,
    );
    await assert.rejects(
      assetApi.saveCanvas(imported.canvasId, {
        ...nodeSave,
        requestId: randomUUID(),
      }),
      (error) => error.code === "REVISION_CONFLICT",
    );
    actualCanvas.document = updatedDocument;
    const projects = await assetApi.canvasProjects({ limit: 50 });
    assert.ok(
      projects.items.some((item) => item.projectId === imported.projectId),
    );
    const canvases = await assetApi.projectCanvases({
      projectId: imported.projectId,
      limit: 50,
    });
    assert.ok(canvases.items.some((item) => item.id === imported.canvasId));
    const savedResults = await Promise.all(
      imported.inputToNode.map((entry) =>
        assetApi.canvasResults(imported.canvasId, entry.nodeId),
      ),
    );
    assert.deepEqual(
      savedResults.map((page) => page.currentResult.assetId),
      imported.inputToNode.map((entry) => entry.assetId),
    );
    const canvasMedia = await assetApi.canvasResolve(
      imported.canvasId,
      imported.inputToNode.map((entry) => entry.assetId),
    );
    assert.ok(
      canvasMedia.items.every((item) => item.available && item.downloadUrl),
    );
    const holds = await fixture.pool.query(
      "SELECT count(*)::int AS count FROM mio_library_references WHERE consumer_kind='canvas-result' AND owner_id='fixture-user'",
    );
    assert.equal(holds.rows[0].count, 2);
    const recycle = await assetApi.recycle();
    assert.equal(recycle.items.length, 1);
    await assetApi.restore({
      requestId: randomUUID(),
      batchIds: [recycle.items[0].batchId],
    });
    assert.equal((await assetApi.recycle()).items.length, 0);
    assert.equal((await assetApi.history()).items.length, 3);
    const resolved = await assetApi.resolve({
      kind: "personal_library",
      libraryItemId: completed.item.libraryItemId,
    });
    assert.equal(
      resolved.sha256,
      createHash("sha256").update(content).digest("hex"),
    );
    const frozenMedia = [...fixture.media.entries()].map(([key, bytes]) => [
      key,
      createHash("sha256").update(bytes).digest("hex"),
    ]);
    const allHolds = (
      await fixture.pool.query(
        "SELECT * FROM mio_library_references ORDER BY id",
      )
    ).rows;
    const deletion = {
      requestId: randomUUID(),
      items: [{ historyId: png.historyId, revision: png.revision }],
    };
    const removed = await assetApi.remove("history", deletion);
    assert.deepEqual(await assetApi.remove("history", deletion), removed);
    assert.equal(
      (await assetApi.history()).items.some(
        (item) => item.historyId === png.historyId,
      ),
      false,
    );
    await assert.rejects(
      assetApi.resolve(source),
      (error) => error.status === 404 || error.status === 409,
    );
    const surviving = await assetApi.resolve({
      kind: "personal_library",
      libraryItemId: independent.items[0].libraryItemId,
    });
    assert.equal(surviving.assetId, png.assetId);
    assert.deepEqual(
      (await assetApi.canvas(imported.canvasId)).document,
      actualCanvas.document,
    );
    const deleteTree = {
      requestId: randomUUID(),
      items: [
        {
          kind: "folder",
          folderId: folder.folderId,
          revision: folder.revision,
        },
      ],
    };
    const removedTree = await assetApi.remove("personal", deleteTree);
    assert.equal(removedTree.items[0].memberCount, 3);
    assert.deepEqual(
      await assetApi.remove("personal", deleteTree),
      removedTree,
    );
    await assert.rejects(
      assetApi.nodes({ folderId: folder.folderId }),
      (error) => error.status === 404,
    );
    await assert.rejects(
      assetApi.location(renamed.libraryItemId),
      (error) => error.status === 404,
    );
    await assert.rejects(
      assetApi.resolve({
        kind: "personal_library",
        libraryItemId: completed.item.libraryItemId,
      }),
      (error) => error.status === 404 || error.status === 409,
    );
    assert.deepEqual(
      (await assetApi.canvas(imported.canvasId)).document,
      actualCanvas.document,
    );
    const heldAfterDeletion = await assetApi.canvasResolve(
      imported.canvasId,
      imported.inputToNode.map((entry) => entry.assetId),
    );
    assert.ok(
      heldAfterDeletion.items.every(
        (item) => item.available && item.downloadUrl,
      ),
    );
    const afterDeleteHolds = (
      await fixture.pool.query(
        "SELECT * FROM mio_library_references ORDER BY id",
      )
    ).rows;
    assert.deepEqual(afterDeleteHolds, allHolds);
    assert.deepEqual(
      [...fixture.media.entries()].map(([key, bytes]) => [
        key,
        createHash("sha256").update(bytes).digest("hex"),
      ]),
      frozenMedia,
    );
    const recycled = await assetApi.recycle();
    assert.equal(recycled.items.length, 2);
    await assetApi.restore({
      requestId: randomUUID(),
      batchIds: recycled.items.map((item) => item.batchId),
    });
    assert.equal((await assetApi.recycle()).items.length, 0);
    assert.equal(
      (await assetApi.nodes({ folderId: folder.folderId })).items.length,
      2,
    );
    assert.equal(
      (await assetApi.history()).items.find(
        (item) => item.historyId === png.historyId,
      ).revision,
      "2",
    );
    assert.equal((await assetApi.resolve(source)).assetId, png.assetId);
    // A lost old response must replay its receipt without deleting the restored record again.
    assert.deepEqual(await assetApi.remove("history", deletion), removed);
    assert.equal(
      (await assetApi.history()).items.some(
        (item) => item.historyId === png.historyId,
      ),
      true,
    );
    // Finalization uses the same HTTP/proxy client; bytes and independent works remain intact.
    assert.deepEqual((await assetApi.capabilities()).recycle, {
      purge: true,
      empty: true,
      disabledReason: null,
    });
    const currentHistory = (await assetApi.history()).items.find(
      (item) => item.historyId === png.historyId,
    );
    const finalHistory = await assetApi.remove("history", {
      requestId: randomUUID(),
      items: [{ historyId: png.historyId, revision: currentHistory.revision }],
    });
    const purgeInput = {
      requestId: randomUUID(),
      batchIds: [finalHistory.items[0].batchId],
    };
    const purged = await assetApi.purge(purgeInput);
    assert.deepEqual(await assetApi.purge(purgeInput), purged);
    assert.equal(purged.physicalDeletion, false);
    await assert.rejects(
      assetApi.restore({
        requestId: randomUUID(),
        batchIds: purgeInput.batchIds,
      }),
      (error) => error.status === 409,
    );
    const currentFolder = (await assetApi.nodes()).items.find(
      (item) => item.folderId === folder.folderId,
    );
    const frozenTree = await assetApi.remove("personal", {
      requestId: randomUUID(),
      items: [
        {
          kind: "folder",
          folderId: folder.folderId,
          revision: currentFolder.revision,
        },
      ],
    });
    let emptyInput;
    const recycleDom = createDomFixture();
    recycleController = createAssetLibrary({
      document: recycleDom.document,
      api: {
        ...assetApi,
        emptyRecycle: (input, options) => {
          emptyInput = structuredClone(input);
          return assetApi.emptyRecycle(input, options);
        },
      },
    });
    recycleController.setContext({
      userId: "fixture-user",
      sessionId: "fixture-session",
      mode: "dev",
    });
    recycleController.activate(true, "recycle");
    await loaded(recycleController);
    assert.equal(
      recycleDom.document.getElementById("assetEmpty").disabled,
      false,
    );
    await recycleDom.document.getElementById("assetEmpty").click();
    assert.equal(recycleDom.document.getElementById("assetDialog").open, true);
    await recycleDom.document.getElementById("assetDialogAccept").click();
    const acceptanceDeadline = Date.now() + 5000;
    while (
      (!recycleController.state.operations.length ||
        recycleController.state.busy) &&
      Date.now() < acceptanceDeadline
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(recycleController.state.operations[0].kind, "recycle-empty");
    const operation = await assetApi.recycleOperation(
      recycleController.state.operations[0].id,
    );
    assert.equal(operation.totalCount, 1);
    assert.equal(
      (await assetApi.emptyRecycle(emptyInput)).operationId,
      operation.operationId,
    );
    const laterHistory = (await assetApi.history()).items[0];
    const laterDeleted = await assetApi.remove("history", {
      requestId: randomUUID(),
      items: [
        { historyId: laterHistory.historyId, revision: laterHistory.revision },
      ],
    });
    let finalOperation;
    const deadline = Date.now() + 15000;
    do {
      finalOperation = await assetApi.recycleOperation(operation.operationId);
      if (finalOperation.state === "succeeded") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    assert.equal(finalOperation.state, "succeeded");
    assert.equal(finalOperation.processedCount, 1);
    assert.equal(finalOperation.failedCount, 0);
    assert.deepEqual(
      (await assetApi.recycle()).items.map((item) => item.batchId),
      [laterDeleted.items[0].batchId],
    );
    assert.equal(
      (
        await assetApi.resolve({
          kind: "personal_library",
          libraryItemId: independent.items[0].libraryItemId,
        })
      ).assetId,
      png.assetId,
    );
    assert.deepEqual(
      (await assetApi.canvas(imported.canvasId)).document,
      actualCanvas.document,
    );
    assert.deepEqual(
      [...fixture.media.entries()].map(([key, bytes]) => [
        key,
        createHash("sha256").update(bytes).digest("hex"),
      ]),
      frozenMedia,
    );
    const finalizedTree = (
      await fixture.pool.query(
        "SELECT state FROM mio_personal_recycle_batches WHERE id=$1",
        [frozenTree.items[0].batchId],
      )
    ).rows[0];
    assert.equal(finalizedTree.state, "purged");
    const uploadDom = createDomFixture();
    let uploadTickets;
    const uploadController = createAssetLibrary({
      document: uploadDom.document,
      api: {
        ...assetApi,
        uploads: async (input, options) => {
          const result = await assetApi.uploads(input, options);
          uploadTickets = result.items;
          return result;
        },
      },
    });
    uploadController.setContext({
      userId: "fixture-user",
      sessionId: "fixture-session",
      mode: "dev",
    });
    uploadController.activate(true, "library");
    await loaded(uploadController);
    const uploadWork = uploadController.upload([
      new File([content], "取消的.png", { type: "image/png" }),
      new File([content], "保留的.png", { type: "image/png" }),
    ]);
    const uploadRows = uploadDom.document.getElementById("assetUploads");
    await uploadRows.children[0].querySelector("button").click();
    await uploadWork;
    const sessionStates = await fixture.pool.query(
      "SELECT asset_id,state FROM mio_personal_uploads WHERE asset_id=ANY($1::uuid[]) ORDER BY asset_id",
      [uploadTickets.map((item) => item.uploadId)],
    );
    const stateById = new Map(
      sessionStates.rows.map((row) => [row.asset_id, row.state]),
    );
    assert.equal(stateById.get(uploadTickets[0].uploadId), "cancelled");
    assert.equal(stateById.get(uploadTickets[1].uploadId), "completed");
    assert.ok(
      uploadController.state.items.some((item) => item.name === "保留的.png"),
    );
    assert.ok(
      !uploadController.state.items.some((item) => item.name === "取消的.png"),
    );
    uploadController.activate(false);
    uploadController.setContext({ mode: "dev", userId: null });
    cookie = "";
    await assert.rejects(assetApi.nodes(), (error) => error.status === 401);
  } finally {
    recycleController?.activate(false);
    recycleController?.setContext({ mode: "dev", userId: null });
    globalThis.fetch = originalFetch;
    if (proxy && proxy.exitCode === null) {
      const ended = once(proxy, "exit");
      proxy.kill("SIGTERM");
      await ended;
    }
    await fixture.close();
    await rm(directory, { recursive: true, force: true });
  }
});
