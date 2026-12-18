// scripts/lib/style_class_refs.mjs
//
// Shared class -> style-reference routing for the flight runners
// (iso3d_batch.mjs, preflight_cells.mjs, fixwater_klein4b.mjs).
//
// Every style carries one ref per Stage 1 prompt class:
//   LAND        <style>_ref_land.jpg   dry inland fabric, zero water
//   WATER_STYLE <style>_ref_coast.jpg  clean shoreline split
//   FOREST      <style>_ref_forest.jpg pure canopy
//   WATER_ONLY  <style>_ref_water.jpg  pure calm open water
// Callers fall back to their own default ref when the class file is absent.
import fs from "node:fs";
import path from "node:path";

export const CLASS_REF_SUFFIX = Object.freeze({
  LAND: "land",
  WATER_STYLE: "coast",
  FOREST: "forest",
  WATER_ONLY: "water",
});

export const STYLE_REF_ALIASES = Object.freeze({
  studioghibli: "ghibli",
  cyberpunk: "cyber",
});

export function classRefSuffix(promptClass) {
  return CLASS_REF_SUFFIX[String(promptClass || "").toUpperCase()] || "";
}

/** Candidate file names for this style/class, canonical name first. */
export function classRefCandidates({ style, promptClass } = {}) {
  const suffix = classRefSuffix(promptClass);
  if (!suffix || !style) return [];
  const key = String(style).toLowerCase();
  const names = [`${key}_ref_${suffix}.jpg`];
  const alias = STYLE_REF_ALIASES[key];
  if (alias) names.push(`${alias}_ref_${suffix}.jpg`);
  return names;
}

/**
 * Resolve an existing class ref file in the given directories (in order).
 * Returns { refPath, refName, refKind } or null when no class ref exists.
 * existsSync is injectable so the routing can be unit-tested without files.
 */
export function resolveClassRef({
  style,
  promptClass,
  dirs = [],
  existsSync = fs.existsSync,
} = {}) {
  for (const name of classRefCandidates({ style, promptClass })) {
    for (const dir of dirs) {
      const candidate = dir ? path.resolve(dir, name) : path.resolve(name);
      if (existsSync(candidate)) {
        return { refPath: candidate, refName: name, refKind: classRefSuffix(promptClass) };
      }
    }
  }
  return null;
}
