import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const root = process.cwd();
const stashDir = path.join(root, ".tauri-export-stash");

const pathsToStash = [
  {
    src: path.join(root, "src", "app", "api"),
    dst: path.join(stashDir, "api"),
  },
  {
    src: path.join(root, "src", "app", "trades", "[id]"),
    dst: path.join(stashDir, "trade_id_route"),
  },
];

function moveSync(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
}

const moved = [];

try {
  // Clean .next to avoid stale server route types during static export
  const nextDir = path.join(root, ".next");
  if (fs.existsSync(nextDir)) {
    fs.rmSync(nextDir, { recursive: true, force: true });
  }

  for (const item of pathsToStash) {
    if (fs.existsSync(item.src)) {
      moveSync(item.src, item.dst);
      moved.push(item);
    }
  }

  execSync("npx next build", {
    stdio: "inherit",
    env: {
      ...process.env,
      TAURI_BUILD: "1",
    },
  });

  // Never bundle local user uploads from public/uploads into the desktop installer
  const outUploads = path.join(root, "out", "uploads");
  if (fs.existsSync(outUploads)) {
    fs.rmSync(outUploads, { recursive: true, force: true });
  }
} finally {
  for (const item of moved.reverse()) {
    if (fs.existsSync(item.dst)) {
      moveSync(item.dst, item.src);
    }
  }
  if (fs.existsSync(stashDir)) {
    fs.rmSync(stashDir, { recursive: true, force: true });
  }
}
