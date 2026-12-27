import fs from "node:fs";
import path from "node:path";

const DEFAULT_DATA_DIR = path.join(import.meta.dirname, "..", "src", "_data");

function readJsonIfExists(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function normalizeSummaryEntry(item, fallbackRepo) {
  const repo = item.repo || item.distro || fallbackRepo;
  const distro = item.distro || repo;
  return {
    ...item,
    repo,
    distro,
    detail_url: `/packages/${repo}/${item.name}/`,
  };
}

export function loadRepoShards(dataDir = DEFAULT_DATA_DIR) {
  const reposDir = path.join(dataDir, "repos");
  const legacyPkgsPath = path.join(dataDir, "packages.json");
  const shards = {};
  let usedLegacyArchlinux = false;

  if (fs.existsSync(reposDir)) {
    const files = fs.readdirSync(reposDir)
      .filter((f) => f.endsWith(".json"))
      .sort();

    for (const file of files) {
      const repoName = path.basename(file, ".json");
      const entries = readJsonIfExists(path.join(reposDir, file), []);
      if (!Array.isArray(entries)) continue;
      shards[repoName] = entries.map((item) =>
        normalizeSummaryEntry(item, repoName)
      );
    }
  }

  // Seamless fallback before workflow-build-kit's first sharded gen_data.sh run
  // migrates legacy flat src/_data/packages.json -> src/_data/repos/archlinux.json.
  if (!Object.hasOwn(shards, "archlinux") && fs.existsSync(legacyPkgsPath)) {
    const legacyEntries = readJsonIfExists(legacyPkgsPath, []);
    if (Array.isArray(legacyEntries)) {
      shards.archlinux = legacyEntries.map((item) =>
        normalizeSummaryEntry(item, "archlinux")
      );
      usedLegacyArchlinux = true;
    }
  }

  return { shards, usedLegacyArchlinux };
}

export function loadAllDetails(dataDir = DEFAULT_DATA_DIR) {
  const detailsDir = path.join(dataDir, "packageDetails");
  const details = {};
  if (!fs.existsSync(detailsDir)) return details;

  const dirEntries = fs.readdirSync(detailsDir, { withFileTypes: true });

  // 1. Load sharded packageDetails/<repo>/<name>.json subdirectories
  for (const entry of dirEntries) {
    if (!entry.isDirectory()) continue;
    const repo = entry.name;
    const repoDir = path.join(detailsDir, repo);
    details[repo] ??= {};
    const files = fs.readdirSync(repoDir).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      const pkgName = path.basename(file, ".json");
      const parsed = readJsonIfExists(path.join(repoDir, file));
      if (parsed && typeof parsed === "object") {
        details[repo][pkgName] = {
          ...parsed,
          repo: parsed.repo || parsed.distro || repo,
          distro: parsed.distro || repo,
        };
      }
    }
  }

  // 2. Fallback to legacy flat packageDetails/<name>.json for archlinux
  for (const entry of dirEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const pkgName = path.basename(entry.name, ".json");
    details.archlinux ??= {};
    if (Object.hasOwn(details.archlinux, pkgName)) continue;
    const parsed = readJsonIfExists(path.join(detailsDir, entry.name));
    if (parsed && typeof parsed === "object") {
      details.archlinux[pkgName] = {
        ...parsed,
        repo: parsed.repo || parsed.distro || "archlinux",
        distro: parsed.distro || "archlinux",
      };
    }
  }

  return details;
}

export function mergePackagesFromShards(shards) {
  const merged = [];
  for (const repo of Object.keys(shards).sort()) {
    for (const item of shards[repo]) {
      merged.push(item);
    }
  }

  merged.sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return a.repo.localeCompare(b.repo);
  });

  return merged;
}

export function computeUpdates(packages) {
  return packages
    .filter((p) => Boolean(p.last_updated))
    .map((p) => ({
      repo: p.repo,
      distro: p.distro,
      name: p.name,
      version: p.version,
      date: p.last_updated,
      detail_url: p.detail_url,
    }))
    .sort((a, b) => {
      const byDate = b.date.localeCompare(a.date);
      if (byDate !== 0) return byDate;
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) return byName;
      return a.repo.localeCompare(b.repo);
    })
    .slice(0, 20);
}

export function computeStats(
  packages,
  details,
  usedLegacyArchlinux = false,
  dataDir = DEFAULT_DATA_DIR,
) {
  const nowMs = Date.now();
  const weekAgoMs = nowMs - 7 * 86400 * 1000;
  const yearAgoMs = nowMs - 365 * 86400 * 1000;

  const maintainers = new Set();
  let orphanPackages = 0;
  let added7Days = 0;
  let archHasFirstAdded = false;
  let updated7Days = 0;
  let updatedYear = 0;
  let neverUpdated = 0;
  let outdated = 0;

  for (const pkg of packages) {
    if (pkg.maintainer) {
      maintainers.add(pkg.maintainer);
    } else {
      orphanPackages++;
    }

    if (!pkg.build_status || pkg.build_status === "unknown") {
      neverUpdated++;
    }

    if (pkg.last_updated) {
      const luMs = Date.parse(pkg.last_updated);
      if (!Number.isNaN(luMs)) {
        if (luMs >= weekAgoMs) updated7Days++;
        if (luMs >= yearAgoMs) updatedYear++;
      }
    }

    const addedStr = pkg.first_added ||
      details?.[pkg.repo]?.[pkg.name]?.first_added || null;
    if (addedStr) {
      if (pkg.repo === "archlinux") archHasFirstAdded = true;
      const addedMs = Date.parse(addedStr);
      if (!Number.isNaN(addedMs) && addedMs >= weekAgoMs) {
        added7Days++;
      }
    }

    if (pkg.outdated === true) {
      outdated++;
    }
  }

  // Preserve pre-migration added_7_days from legacy stats.json until gen_data.sh
  // backfills first_added into repos/archlinux.json.
  if (usedLegacyArchlinux && !archHasFirstAdded) {
    const legacyStats = readJsonIfExists(path.join(dataDir, "stats.json"));
    if (legacyStats && typeof legacyStats.added_7_days === "number") {
      added7Days += legacyStats.added_7_days;
    }
  }

  return {
    packages: packages.length,
    orphan_packages: orphanPackages,
    added_7_days: added7Days,
    updated_7_days: updated7Days,
    updated_year: updatedYear,
    never_updated: neverUpdated,
    registered_users: 1,
    package_maintainers: maintainers.size,
    my_packages: packages.length,
    my_outdated: outdated,
  };
}

export function loadCatalog(dataDir = DEFAULT_DATA_DIR) {
  const { shards, usedLegacyArchlinux } = loadRepoShards(dataDir);
  const details = loadAllDetails(dataDir);
  const packages = mergePackagesFromShards(shards);
  const updates = computeUpdates(packages);
  const stats = computeStats(packages, details, usedLegacyArchlinux, dataDir);
  return {
    packages,
    details,
    updates,
    stats,
    shards,
  };
}

export function emitDataEndpoints(outputDir, dataDir = DEFAULT_DATA_DIR) {
  const catalog = loadCatalog(dataDir);
  fs.mkdirSync(outputDir, { recursive: true });

  const writeMirrored = (relPath, content) => {
    for (
      const dest of [
        path.join(outputDir, relPath),
        path.join(outputDir, "data", relPath),
      ]
    ) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
    }
  };

  // 1. Merged /packages.json and /data/packages.json
  writeMirrored(
    "packages.json",
    JSON.stringify(catalog.packages, null, 2) + "\n",
  );

  // 2. Per-repo /repos/<repo>.json and /data/repos/<repo>.json
  for (const [repo, list] of Object.entries(catalog.shards)) {
    writeMirrored(
      path.join("repos", `${repo}.json`),
      JSON.stringify(list, null, 2) + "\n",
    );
  }

  // 3. Per-package /packageDetails/<repo>/<name>.json (and legacy flat mirror if present)
  const detailsDir = path.join(dataDir, "packageDetails");
  if (fs.existsSync(detailsDir)) {
    const entries = fs.readdirSync(detailsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const repo = entry.name;
        const repoDir = path.join(detailsDir, repo);
        for (const file of fs.readdirSync(repoDir)) {
          if (!file.endsWith(".json")) continue;
          const raw = fs.readFileSync(path.join(repoDir, file), "utf8");
          writeMirrored(path.join("packageDetails", repo, file), raw);
        }
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        const raw = fs.readFileSync(path.join(detailsDir, entry.name), "utf8");
        // Keep legacy flat /packageDetails/<name>.json during transition AND expose /packageDetails/archlinux/<name>.json
        writeMirrored(path.join("packageDetails", entry.name), raw);
        const shardedCandidate = path.join(
          detailsDir,
          "archlinux",
          entry.name,
        );
        if (!fs.existsSync(shardedCandidate)) {
          writeMirrored(
            path.join("packageDetails", "archlinux", entry.name),
            raw,
          );
        }
      }
    }
  }

  return catalog;
}
