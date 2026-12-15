// scripts/lib/style_refs_sync.mjs
//
// Fail-closed check that style reference images (*_ref*.jpg / *_ref*.png) are
// identical across D:\github\imageschedule, D:\github\imageschedule2, and
// D:\github\artwork root directories (and between edited_refs_v24/ and root).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_ROOTS = [
  "D:/github/imageschedule",
  "D:/github/imageschedule2",
  "D:/github/artwork",
];

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    size: buf.length,
    hash: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

function listRefFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /_ref.*\.(jpe?g|png|webp)$/i.test(e.name))
    .map((e) => e.name)
    .sort();
}

export function verifyStyleRefsSync({
  repoRoot = process.cwd(),
  roots = DEFAULT_ROOTS,
  allowDrift = process.env.ALLOW_STYLE_REF_DRIFT === "1",
} = {}) {
  const mismatches = [];
  const checkedFiles = new Set();

  // 1. Intra-repo check: edited_refs_v24/<name> vs <repoRoot>/<name>
  const v24Dir = path.join(repoRoot, "edited_refs_v24");
  for (const name of listRefFiles(v24Dir)) {
    const aPath = path.join(v24Dir, name);
    const bPath = path.join(repoRoot, name);
    checkedFiles.add(name);
    if (!fs.existsSync(bPath)) {
      mismatches.push({ file: name, detail: `exists in edited_refs_v24/ but missing in ${repoRoot}` });
      continue;
    }
    const a = sha256File(aPath);
    const b = sha256File(bPath);
    if (a.hash !== b.hash) {
      mismatches.push({
        file: name,
        detail: `edited_refs_v24 (${a.size}B ${a.hash.slice(0, 8)}) != root (${b.size}B ${b.hash.slice(0, 8)})`,
      });
    }
  }

  // 2. Cross-repo check: compare across all existing local roots
  const activeRoots = roots.filter((r) => fs.existsSync(r));
  if (activeRoots.length >= 2) {
    const allNames = new Set();
    for (const r of activeRoots) {
      for (const n of listRefFiles(r)) allNames.add(n);
    }
    for (const name of [...allNames].sort()) {
      checkedFiles.add(name);
      const versions = [];
      for (const r of activeRoots) {
        const p = path.join(r, name);
        if (fs.existsSync(p)) {
          const info = sha256File(p);
          versions.push({ root: r, ...info });
        }
      }
      if (versions.length < 2) continue;
      const base = versions[0];
      const diffs = versions.filter((v) => v.hash !== base.hash);
      if (diffs.length > 0) {
        const summary = versions
          .map((v) => `${path.basename(v.root)}(${v.size}B ${v.hash.slice(0, 8)})`)
          .join(" != ");
        mismatches.push({ file: name, detail: summary });
      }
    }
  }

  return {
    ok: mismatches.length === 0 || allowDrift,
    allowDrift,
    activeRoots,
    checkedCount: checkedFiles.size,
    mismatches,
  };
}
