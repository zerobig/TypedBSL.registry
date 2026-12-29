// contentHash пакета — порт TypedBsl.Compiler.Packages.ContentHash (C#).
//
// sha256 «канонического дерева» каталога: для каждого файла по возрастанию
// ordinal пути в хеш идёт
//   «<относительный POSIX-путь>\n<hex sha256 содержимого>\n».
// Текстовые файлы (в первых 8000 байт нет нулевого) нормализуются: CRLF → LF —
// иначе хеш рабочей копии Windows расходился бы с хешем архива GitHub.
// Хеш не зависит от порядка обхода ФС: список файлов сортируется.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const HASH_PREFIX = 'sha256:';

/// sha256 содержимого файла (hex, нижний регистр), переводы строк текста
/// нормализованы. Пустой файл даёт «e3b0c442…» — sha256 от нуля байт.
export function hashFile(filePath) {
    const raw = readFileSync(filePath);
    return createHash('sha256').update(normalizeLineEndings(raw)).digest('hex');
}

function normalizeLineEndings(bytes) {
    // Бинарник — по нулевому байту в начале файла (как LooksLikeText в C#).
    const limit = Math.min(bytes.length, 8000);
    for (let i = 0; i < limit; i++) {
        if (bytes[i] === 0) return bytes;
    }
    if (!bytes.includes(0x0d)) return bytes;

    const out = Buffer.alloc(bytes.length);
    let n = 0;
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0x0d && i + 1 < bytes.length && bytes[i + 1] === 0x0a) continue;
        out[n++] = bytes[i];
    }
    return out.subarray(0, n);
}

/// Относительные POSIX-пути всех файлов каталога по возрастанию ordinal.
export function listFiles(directory) {
    const root = path.resolve(directory);
    const files = [];
    walk(root);
    files.sort(compareOrdinal);
    return files;

    function walk(dir) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile()) files.push(toRelative(root, full));
        }
    }
}

/// contentHash каталога: `sha256:<hex>`.
export function contentHash(directory) {
    const root = path.resolve(directory);
    const hash = createHash('sha256');
    for (const relative of listFiles(root)) {
        const full = path.join(root, ...relative.split('/'));
        hash.update(relative, 'utf8');
        hash.update('\n');
        hash.update(hashFile(full), 'utf8');
        hash.update('\n');
    }
    return HASH_PREFIX + hash.digest('hex');
}

/// string.CompareOrdinal в C# — сравнение кодовых единиц UTF-16: порядок должен
/// совпадать с компилятором, иначе хеши разойдутся.
export function compareOrdinal(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}

function toRelative(root, full) {
    return path.relative(root, full).split(path.sep).join('/');
}
