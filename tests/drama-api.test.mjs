import assert from "node:assert/strict";
import test from "node:test";
import {
  createDramaApi,
  dramaResultSource,
  MAX_ASSET_UPLOAD_BYTES,
  putAssetBytes,
  validateUploadTarget,
} from "../public/drama-api.js";

const project = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

test("drama api maps every manual workspace route to the current same-origin contract", async () => {
  const calls = [];
  const api = createDramaApi({
    request: async (url, options = {}) => {
      calls.push({ url, options });
      return {};
    },
  });
  await api.projects({ q: "雨夜", limit: 20 });
  await api.createProject({ requestId: "req", name: "项目" });
  await api.project(project);
  await api.patchProject(project, { baseRevision: "1", name: "新名" });
  await api.archiveProject(project, { requestId: "req" });
  await api.overview(project);
  await api.resolveProjectAssets(project, ["asset"]);
  await api.episodes(project, { cursor: "cursor" });
  await api.createEpisode(project, { requestId: "req", title: "第一集" });
  await api.patchEpisode(other, { baseRevision: "2", title: "改名" });
  await api.deleteEpisode(other, { requestId: "req" });
  await api.subjects(project, { type: "character", episodeId: other });
  await api.createSubject(project, { requestId: "req", type: "character", name: "阿青" });
  await api.subject(other);
  await api.patchSubject(other, { baseRevision: "1", name: "新名" });
  await api.deleteSubject(other, { requestId: "req" });
  await api.addSubjectCandidate(other, {
    requestId: "req",
    source: { kind: "generation_history", historyId: "history" },
  });
  await api.deleteSubjectCandidate(other, project, { requestId: "req" });
  await api.setSubjectPrimary(other, { candidateId: project, baseRevision: "3" });
  await api.cancelSubjectPrimary(other, { baseRevision: "4" });
  await api.setEpisodeSubjects(other, { requestId: "req", subjectIds: [project] });
  await api.storyboard(other, { limit: 100 });
  await api.createShot(other, { requestId: "req", content: { heading: "雨夜" } });
  await api.patchShot(project, { baseRevision: "5", content: { heading: "清晨" } });
  await api.deleteShot(project, { requestId: "req" });
  await api.copyShot(project, { requestId: "req" });
  await api.addShotCandidate(project, {
    requestId: "req",
    source: { kind: "personal_library", libraryItemId: "library" },
    mediaType: "image",
  });
  await api.deleteShotCandidate(project, other, { requestId: "req" });
  await api.setShotFinal(project, { candidateId: other, baseRevision: "6" });
  await api.cancelShotFinal(project, { baseRevision: "7", mediaType: "video" });
  await api.reorderStoryboard(other, {
    requestId: "req",
    baseRevision: "1",
    shotIds: [project],
  });

  assert.equal(calls.length, 31);
  assert.deepEqual(
    calls.slice(0, 4).map((call) => [call.url, call.options.method || "GET"]),
    [
      ["/api/v1/drama-projects?q=%E9%9B%A8%E5%A4%9C&limit=20", "GET"],
      ["/api/v1/drama-projects", "POST"],
      [`/api/v1/drama-projects/${project}`, "GET"],
      [`/api/v1/drama-projects/${project}`, "PATCH"],
    ],
  );
  assert.deepEqual(calls[1].options.json, { requestId: "req", name: "项目" });
  assert.equal(calls[4].options.method, "DELETE");
  assert.equal(
    calls[6].url,
    `/api/v1/drama-projects/${project}/assets/resolve`,
  );
  assert.deepEqual(calls[6].options.json, { assetIds: ["asset"] });
  assert.equal(calls[8].url, `/api/v1/drama-projects/${project}/episodes`);
  assert.equal(calls[11].url, `/api/v1/drama-projects/${project}/subjects?type=character&episodeId=${other}`);
  assert.equal(calls[16].url, `/api/v1/drama-subjects/${other}/candidates`);
  assert.deepEqual(calls[16].options.json, {
    requestId: "req",
    source: { kind: "generation_history", historyId: "history" },
  });
  assert.equal(calls[17].options.method, "DELETE");
  assert.equal(calls[18].url, `/api/v1/drama-subjects/${other}/primary`);
  assert.equal(calls[18].options.json.requestId, undefined);
  assert.equal(calls[19].options.json.requestId, undefined);
  assert.equal(calls[21].url, `/api/v1/drama-episodes/${other}/storyboard?limit=100`);
  assert.deepEqual(calls[26].options.json, {
    requestId: "req",
    source: { kind: "personal_library", libraryItemId: "library" },
    mediaType: "image",
  });
  assert.deepEqual(calls[26].options.json.source, {
    kind: "personal_library",
    libraryItemId: "library",
  });
  assert.equal(calls[26].options.json.mediaType, "image");
  assert.equal(calls[29].options.json.requestId, undefined);
  assert.deepEqual(calls[29].options.json, { baseRevision: "7", mediaType: "video" });
});

test("drama result source is an explicit business reference", () => {
  assert.deepEqual(dramaResultSource(project, other), {
    kind: "drama_result",
    projectId: project,
    assetId: other,
  });
});


test("asset upload init, browser PUT and completion follow the existing generic asset chain", async () => {
  const calls = [];
  const api = createDramaApi({
    request: async (url, options = {}) => {
      calls.push({ url, options });
      return {};
    },
  });
  await api.upload({ filename: "clip.mp4", contentType: "video/mp4", size: 12 });
  await api.completeUpload("asset-id");
  assert.equal(calls[0].url, "/api/v1/assets/uploads");
  assert.deepEqual(calls[0].options.json, {
    filename: "clip.mp4",
    contentType: "video/mp4",
    size: 12,
  });
  assert.equal(calls[1].url, "/api/v1/assets/asset-id/complete");
  assert.deepEqual(calls[1].options.json, {});

  const fetches = [];
  const file = { type: "video/mp4", size: 12 };
  await putAssetBytes({
    uploadUrl: "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/key?sign=1",
    uploadHeaders: { "x-cos-acl": "private" },
    file,
    signal: new AbortController().signal,
    fetchImpl: async (url, options) => {
      fetches.push({ url, options });
      return { ok: true };
    },
  });
  assert.equal(fetches.length, 1);
  assert.equal(
    fetches[0].url,
    "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/key?sign=1",
  );
  assert.equal(fetches[0].options.method, "PUT");
  assert.equal(fetches[0].options.credentials, "omit");
  assert.equal(fetches[0].options.body, file);
  assert.equal(fetches[0].options.headers["x-cos-acl"], "private");
  assert.equal(fetches[0].options.headers["content-type"], "video/mp4");
  assert.equal(MAX_ASSET_UPLOAD_BYTES, 1_073_741_824);

  await putAssetBytes({
    uploadUrl: "http://127.0.0.1:54321/object/key",
    uploadHeaders: {},
    file: { type: "image/png" },
    ownPort: "4320",
    fetchImpl: async (url, options) => {
      fetches.push({ url, options });
      return { ok: true };
    },
  });
  assert.equal(
    fetches[1].url,
    "/demo-api/cos-upload?target=http%3A%2F%2F127.0.0.1%3A54321%2Fobject%2Fkey",
  );
  assert.equal(fetches[1].options.credentials, "include");
});

test("upload targets mirror the COS allowlist and reject unsafe destinations", async () => {
  assert.ok(
    validateUploadTarget(
      "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/key?sign=1",
    ),
  );
  assert.ok(
    validateUploadTarget("http://127.0.0.1:54321/object/key", "4320"),
  );
  for (const target of [
    "http://127.0.0.1:4320/object/key",
    "http://example.test/object/key",
    "https://bucket.example.test/object/key",
    "https://user:pass@bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/key",
    "https://bucket-1250000000.cos.ap-shanghai.myqcloud.com/object/key#fragment",
    "not-a-url",
  ])
    assert.equal(validateUploadTarget(target, "4320"), null, target);

  let called = 0;
  await assert.rejects(
    putAssetBytes({
      uploadUrl: "https://evil.example.test/object/key",
      file: { type: "image/png" },
      fetchImpl: async () => {
        called += 1;
        return { ok: true };
      },
    }),
    (error) => error.code === "UPLOAD_TARGET_DENIED",
  );
  assert.equal(called, 0);
});
