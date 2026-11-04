// Minimal, dependency-free ZIP writer and reader for the release package.
//
// Writer: deflated entries, UTF-8 names, sorted by name, a fixed timestamp
// (1980-01-01) and fixed attributes, so the same files give the same archive
// with the same Node.js/zlib version. No ZIP64: every file and the archive
// must stay below 4 GiB (the package is a few MB).
//
// Reader: parses the central directory, rejects unsafe names (absolute paths,
// drive letters, backslashes, "..", duplicates), and checks every entry's
// CRC-32 and size after inflating.

import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
const UTF8 = 0x0800;
const MAX = 0xffffffff;

/**
 * @param {{ name: string, data: Buffer }[]} entries  names use "/" separators
 * @returns {Buffer}
 */
export function writeZip(entries) {
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, data } of sorted) {
        assertSafeName(name);
        const nameBuf = Buffer.from(name, "utf8");
        const compressed = deflateRawSync(data, { level: 9 });
        const crc = crc32(data);
        if (data.length >= MAX || compressed.length >= MAX || offset >= MAX) throw new Error("ZIP64 is not supported");

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(UTF8, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(DOS_TIME, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        locals.push(local, nameBuf, compressed);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix, so the mode below is honoured
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(UTF8, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(DOS_TIME, 12);
        central.writeUInt16LE(DOS_DATE, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file, rw-r--r--
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBuf);

        offset += local.length + nameBuf.length + compressed.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(sorted.length, 8);
    end.writeUInt16LE(sorted.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, cd, end]);
}

/** Throws unless `name` is a relative path with "/" separators and no "." or ".." segments. */
export function assertSafeName(name) {
    if (typeof name !== "string" || !name || name.length > 1024) throw new Error(`Unsafe ZIP entry name: ${name}`);
    if (name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.includes("\0")) {
        throw new Error(`Unsafe ZIP entry name: ${name}`);
    }
    if (name.split("/").some((s) => s === "" || s === "." || s === "..")) throw new Error(`Unsafe ZIP entry name: ${name}`);
}

/**
 * @param {Buffer} zip
 * @returns {{ name: string, data: Buffer }[]}
 */
export function readZip(zip) {
    let end = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
        if (zip.readUInt32LE(i) === 0x06054b50) {
            end = i;
            break;
        }
    }
    if (end < 0) throw new Error("Not a ZIP file: no end-of-central-directory record");
    const count = zip.readUInt16LE(end + 10);
    const cdSize = zip.readUInt32LE(end + 12);
    let p = zip.readUInt32LE(end + 16);
    if (p + cdSize > end) throw new Error("Corrupt ZIP: central directory out of range");

    const entries = [];
    const seen = new Set();
    for (let n = 0; n < count; n++) {
        if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt ZIP: bad central directory entry");
        const flags = zip.readUInt16LE(p + 8);
        const method = zip.readUInt16LE(p + 10);
        const crc = zip.readUInt32LE(p + 16);
        const compSize = zip.readUInt32LE(p + 20);
        const size = zip.readUInt32LE(p + 24);
        const nameLen = zip.readUInt16LE(p + 28);
        const extraLen = zip.readUInt16LE(p + 30);
        const commentLen = zip.readUInt16LE(p + 32);
        const localOffset = zip.readUInt32LE(p + 42);
        const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
        p += 46 + nameLen + extraLen + commentLen;

        if (flags & 0x1) throw new Error(`Encrypted ZIP entries are not supported: ${name}`);
        if (name.endsWith("/")) continue; // directory entry
        assertSafeName(name);
        const key = name.toLowerCase();
        if (seen.has(key)) throw new Error(`Duplicate ZIP entry: ${name}`);
        seen.add(key);

        if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Corrupt ZIP: bad local header for ${name}`);
        const start = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
        const raw = zip.subarray(start, start + compSize);
        const data = method === 8 ? inflateRawSync(raw) : method === 0 ? Buffer.from(raw) : null;
        if (!data) throw new Error(`Unsupported compression method ${method} for ${name}`);
        if (data.length !== size || crc32(data) !== crc) throw new Error(`Corrupt ZIP entry (size or CRC-32): ${name}`);
        entries.push({ name, data });
    }
    return entries;
}
