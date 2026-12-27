import fs from "node:fs";
import path from "node:path";
import { emitDataEndpoints, loadCatalog } from "./lib/repoData.mjs";

export default function (eleventyConfig) {
  // Passthrough static assets
  eleventyConfig.addPassthroughCopy({ "src/static": "static" });
  // Passthrough CNAME for custom domain on GitHub Pages
  eleventyConfig.addPassthroughCopy({ "src/CNAME": "CNAME" });

  // Inject aggregated multi-repo catalog (`catalog.{packages,details,updates,stats}`)
  // without colliding with legacy `src/_data/{packages,stats,updates}.json` files
  // before workflow-build-kit's gen_data.sh migrates them into `repos/*.json`.
  eleventyConfig.addGlobalData("catalog", () => loadCatalog());

  // After build, emit JSON endpoints (/packages.json, /repos/<repo>.json,
  // /packageDetails/<repo>/<name>.json, plus /data/ mirrors) and generate
  // legacy /packages/<name>/ redirect stubs.
  eleventyConfig.on("eleventy.after", ({ dir }) => {
    const outputDir = dir.output || "_site";
    const catalog = emitDataEndpoints(outputDir);
    const allPackages = catalog.packages;

    // Legacy /packages/<name>/index.html -> /packages/<repo>/<name>/ redirect stubs
    // so existing Registry/README.md links, PR comments, and bookmarks do not 404.
    const escapeHtml = (s) =>
      String(s)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");

    const reservedNames = new Set(["archlinux", "deb", "nix"]);
    const reposByName = new Map();
    for (const pkg of allPackages) {
      if (pkg.repo) reservedNames.add(pkg.repo);
      if (!pkg.name) continue;
      if (!reposByName.has(pkg.name)) {
        reposByName.set(pkg.name, new Set());
      }
      reposByName.get(pkg.name).add(pkg.repo || "archlinux");
    }

    for (const [name, repos] of reposByName.entries()) {
      if (reservedNames.has(name)) continue;
      let targetRepo = null;
      if (repos.has("archlinux")) {
        targetRepo = "archlinux";
      } else if (repos.size === 1) {
        targetRepo = [...repos][0];
      }
      if (!targetRepo) continue;

      const stubPath = path.join(outputDir, "packages", name, "index.html");
      if (fs.existsSync(stubPath)) continue;

      const targetUrl = `/packages/${encodeURIComponent(targetRepo)}/${
        encodeURIComponent(name)
      }/`;
      const safeUrl = escapeHtml(targetUrl);
      const stubHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Redirecting to ${safeUrl}</title>
  <link rel="canonical" href="${safeUrl}">
  <meta http-equiv="refresh" content="0; url=${safeUrl}">
  <script>window.location.replace(${
        JSON.stringify(targetUrl)
      } + window.location.search + window.location.hash);</script>
</head>
<body>
  <p>Redirecting to <a href="${safeUrl}">${safeUrl}</a>...</p>
</body>
</html>
`;
      fs.mkdirSync(path.dirname(stubPath), { recursive: true });
      fs.writeFileSync(stubPath, stubHtml);
    }
  });

  // Filters
  eleventyConfig.addFilter("formatBytes", function (bytes) {
    if (bytes === undefined || bytes === null || isNaN(bytes)) return "";
    const b = Number(bytes);
    if (b === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KiB", "MiB", "GiB", "TiB"];
    const i = Math.floor(Math.log(b) / Math.log(k));
    return (b / Math.pow(k, i)).toFixed(2) + " " + sizes[i];
  });

  eleventyConfig.addFilter("formatDate", function (dateStr) {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toISOString().replace("T", " ").substring(0, 16) + " UTC";
  });

  eleventyConfig.addFilter("numberFormat", function (num, decimals = 2) {
    if (num === undefined || num === null || isNaN(num)) return "0.00";
    return Number(num).toFixed(decimals);
  });

  return {
    dir: {
      input: "src",
      output: "_site",
      includes: "_includes",
      data: "_data",
    },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  };
}
