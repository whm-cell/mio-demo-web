const PARAMETER_ALIASES = {
  ratio: ["ratios", "allowedRatios"],
  resolution: ["resolutions", "allowedResolutions"],
  durationSeconds: ["durations", "allowedDurations", "duration"],
  generateAudio: ["supportsAudio"],
  audioSetting: ["audioSettings"],
  references: ["referenceInputs"],
};

export function descriptorOptions(descriptor) {
  if (Array.isArray(descriptor)) return descriptor;
  if (
    !descriptor ||
    typeof descriptor !== "object" ||
    Array.isArray(descriptor)
  )
    return null;
  const options =
    descriptor.options ||
    descriptor.values ||
    descriptor.allowed ||
    descriptor.allowedValues ||
    descriptor.enum;
  return Array.isArray(options) ? options : null;
}

export function descriptorFor(parameters, key) {
  if (
    !parameters ||
    typeof parameters !== "object" ||
    Array.isArray(parameters)
  )
    return undefined;
  if (Object.hasOwn(parameters, key)) return parameters[key];
  for (const alias of PARAMETER_ALIASES[key] || []) {
    if (!Object.hasOwn(parameters, alias)) continue;
    const value = parameters[alias];
    if (key === "generateAudio" && value === true) return { type: "boolean" };
    return value;
  }
  return undefined;
}
