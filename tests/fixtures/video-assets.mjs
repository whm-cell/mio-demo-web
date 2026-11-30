// Real video admission/storage with synthetic provider metadata. No executor contacts a vendor.
import { randomUUID } from "node:crypto";
const backend = new URL("../../../mio/", import.meta.url);
const load = (path) => import(new URL(path, backend));
export async function createFixtureVideo({
  pool,
  databaseURL,
  objects,
  identity,
  origin,
  materials,
}) {
  await pool.query(
    (await load("src/generations/schema.ts")).generationSchemaSQL,
  );
  const modelRef = "onelink:model:" + randomUUID();
  const parameters = {
    ratios: ["16:9"],
    resolutions: ["720p"],
    durations: [4],
    maxPromptCodepoints: 5000,
    maxImages: 3,
    maxVideos: 1,
    maxAudios: 1,
    maxInputs: 4,
    maxSubjects: 2,
    maxSubjectImages: 2,
    generateAudio: false,
    watermark: false,
    offPeak: false,
    audioSettings: [],
    requiresResolution: false,
    referenceAudioRequiresVisual: true,
    referenceDurations: [4],
    ...(materials ? { materialImages: true } : {}),
  };
  const modes = [
    "start_end",
    "full",
    "video_ref",
    "video_edit",
    "reference_subjects",
  ];
  const route = {
    driver: "volcengine-ark-videos",
    vendor: "volcengine",
    submitPath: "/volc/api/v3/contents/generations/tasks",
    queryPathTemplate: "/volc/api/v3/contents/generations/tasks/{task_id}",
    paramSpec: { supportedModes: modes, parameters },
    requestDefaults: {},
    outputSpec: {},
  };
  const provider = {
    videoCapabilities: async () => ({
      modelRef,
      available: true,
      capabilitiesVersion: "isolated-video-input-v1",
      modes: modes.map((mode) => ({ mode, supported: true, parameters })),
      cancellation: { supported: false },
    }),
    snapshotVideo: async () => ({
      providerConfigId: materials?.providerConfigId || randomUUID(),
      providerRevision: 1,
      credentialVersion: 1,
      catalogVersion: 1,
      adaptationVersion: 1,
      modelRef,
      modelKey: "fixture-video",
      modelId: materials ? "doubao-seedance-2.0" : "isolated-video-input",
      profile: route.driver,
      route,
      credential: {},
      capabilitiesVersion: "isolated-video-input-v1",
      defaultVideoWatermark: false,
    }),
  };
  const store = new (
    await load("src/generations/video-store.ts")
  ).VideoGenerationStore(pool);
  const resolver = (
    await load("src/generations/video-inputs.ts")
  ).createVideoInputResolver(databaseURL, objects);
  const service = (
    await load("src/generations/video-service.ts")
  ).createVideoGenerationService(
    store,
    () => provider,
    { wake() {} },
    resolver.snapshot,
    materials?.service,
  );
  const handler = (
    await load("src/generations/video-http.ts")
  ).createVideoGenerationHandler(service, identity, [origin]);
  return {
    handler,
    modelRef,
    model: {
      modelRef,
      name: "隔离视频输入验证（不调用供应商）",
      modelId: materials ? "doubao-seedance-2.0" : "isolated-video-input",
      video: { runnable: true },
    },
    async close() {
      await service.close();
      await resolver.close();
    },
  };
}
