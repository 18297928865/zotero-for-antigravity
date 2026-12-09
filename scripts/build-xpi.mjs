#!/usr/bin/env node
/**
 * Zero-dependency XPI packager for Zotero for Antigravity.
 * Validates all required plugin files and writes `dist/zotero-for-antigravity.xpi`
 * using standard ZIP format (STORE / DEFLATE via Node's built-in zlib).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");
const OUT_XPI = path.join(DIST_DIR, "zotero-for-antigravity.xpi");

const INCLUDE_ROOTS = ["manifest.json", "bootstrap.js", "chrome", "locale"];

function walkFiles(entryRelPath) {
  const full = path.join(ROOT, entryRelPath);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required plugin path: ${entryRelPath}`);
  }
  const stat = fs.statSync(full);
  if (stat.isFile()) {
    return [entryRelPath.replace(/\\/g, "/")];
  }
  const out = [];
  for (const name of fs.readdirSync(full)) {
    if (name === "__pycache__" || name.endsWith(".pyc") || name === ".DS_Store") continue;
    out.push(...walkFiles(path.join(entryRelPath, name)));
  }
  return out;
}

// Standard CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const uncompressedSize = data.length;
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < uncompressedSize;
    const payload = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by: UNIX (3), ZIP 2.0 (20)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0x81a40000, 38); // regular file rw-r--r--
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function main() {
  // Validate manifest.json against Zotero 7-10 mandatory fields (Extension.sys.mjs)
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const zApp = manifest.applications?.zotero;
  if (!zApp?.id) {
    throw new Error("manifest.json missing applications.zotero.id");
  }
  if (!zApp?.update_url || !/^https?:\/\//.test(zApp.update_url)) {
    throw new Error("manifest.json missing valid applications.zotero.update_url (mandatory in Zotero)");
  }
  if (!zApp?.strict_max_version) {
    throw new Error("manifest.json missing applications.zotero.strict_max_version (mandatory in Zotero)");
  }

  const relFiles = INCLUDE_ROOTS.flatMap(walkFiles).sort();
  const entries = relFiles.map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(ROOT, rel)),
  }));

  fs.mkdirSync(DIST_DIR, { recursive: true });
  const zipBuf = buildZipBuffer(entries);
  fs.writeFileSync(OUT_XPI, zipBuf);

  // Keep Zotero update.json in sync with manifest.json and XPI sha256
  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");
  const repoUrl = (manifest.homepage_url || "https://github.com/18297928865/zotero-for-antigravity").replace(/\/+$/, "");
  const updateJson = {
    addons: {
      [zApp.id]: {
        updates: [
          {
            version: manifest.version,
            update_link: `${repoUrl}/releases/download/v${manifest.version}/zotero-for-antigravity.xpi`,
            update_hash: `sha256:${sha256}`,
            applications: {
              zotero: {
                strict_min_version: zApp.strict_min_version || "7.0",
                strict_max_version: zApp.strict_max_version || "11.*",
              },
            },
          },
        ],
      },
    },
  };
  fs.writeFileSync(path.join(ROOT, "update.json"), JSON.stringify(updateJson, null, 2) + "\n", "utf8");

  console.log(`Built ${OUT_XPI} (${entries.length} files, ${(zipBuf.length / 1024).toFixed(1)} KB, sha256:${sha256.slice(0, 12)}...)`);
}

main();
