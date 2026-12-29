#!/usr/bin/env node
// index.json — сводка каталога для `typedbsl package search` и `package list`:
// имя пакета → последняя версия, описание, репозиторий.
//
// Файл генерируется из packages/*.json (единственный источник правды — запись
// пакета) и руками не правится: актуальность index.json проверяет CI
// (scripts/validate.mjs).
//
// Запуск: node scripts/build-index.mjs [--root <dir>]

import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareOrdinal } from './lib/content-hash.mjs';
import { latestVersion, readJsonText } from './lib/entry.mjs';

/// Версия формата index.json (RegistryIndex.CurrentVersion в TypedBSL).
export const INDEX_VERSION = 1;

/// Корень репозитория каталога — каталог над scripts/.
export const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/// Файлы записей каталога: packages/*.json по возрастанию ordinal имени.
export function entryFiles(root) {
    const packagesDir = path.join(root, 'packages');
    if (!existsSync(packagesDir)) return [];
    return readdirSync(packagesDir)
        .filter((name) => name.toLowerCase().endsWith('.json'))
        .sort(compareOrdinal);
}

/// Текст index.json по packages/*.json. Битый JSON — исключение: его ловит
/// validate.mjs и показывает ошибкой, а не «пустым каталогом».
export function buildIndexText(root) {
    const packagesDir = path.join(root, 'packages');
    const packages = {};
    for (const file of entryFiles(root)) {
        const entry = JSON.parse(readJsonText(path.join(packagesDir, file)));
        const name = file.replace(/\.json$/i, '');
        const summary = {};
        const latest = latestVersion(Object.keys(entry.versions ?? {}));
        if (latest !== null) summary.latest = latest;
        summary.description = typeof entry.description === 'string' ? entry.description : '';
        summary.repository = typeof entry.repository === 'string' ? entry.repository : '';
        packages[name] = summary;
    }
    return JSON.stringify({ version: INDEX_VERSION, packages }, null, 2) + '\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseArgs(process.argv.slice(2));
    const root = args.root ? path.resolve(args.root) : defaultRoot;
    const text = buildIndexText(root);
    writeFileSync(path.join(root, 'index.json'), text, 'utf8');
    const count = Object.keys(JSON.parse(text).packages).length;
    console.log(`index.json обновлён: пакетов ${count}.`);
}

/// Простейший разбор аргументов: --root <dir> / --root=<dir>.
function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('--')) continue;
        const eq = arg.indexOf('=');
        if (eq > 0) args[arg.slice(2, eq)] = arg.slice(eq + 1);
        else if (i + 1 < argv.length) args[arg.slice(2)] = argv[++i];
        else args[arg.slice(2)] = true;
    }
    return args;
}
