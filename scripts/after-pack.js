// macOS: ad-hoc sign bundled tools and the app so Apple Silicon will run them without a paid certificate.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== "darwin") return;
  const app = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  const bin = path.join(app, "Contents", "Resources", "bin");
  for (const f of fs.readdirSync(bin)) {
    const p = path.join(bin, f);
    execFileSync("xattr", ["-cr", p]);
    execFileSync("codesign", ["--force", "--sign", "-", p], { stdio: "inherit" });
  }
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  console.log("  • ad-hoc signed", app);
};
