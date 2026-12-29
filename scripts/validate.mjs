#!/usr/bin/env node
// Валидация PR каталога (docs/design/packages.md §2.3 в TypedBSL):
//   1. packages/*.json — по правилам schemas/package-entry.schema.json;
//   2. неизменяемость: версии, уже опубликованные в базовой ветке, нельзя
//      менять или удалять (сравнение с base-ref PR через git);
//   3. index.json совпадает с тем, что даёт scripts/build-index.mjs;
//   4. --verify-hashes: contentHash (и число файлов) сходятся с архивом
//      коммита на GitHub — codeload.github.com/<owner>/<repo>/zip/<commit>.
//
// Запуск: node scripts/validate.mjs [--root <dir>] [--base-ref <ref>]
//         [--verify-hashes]
// Окружение: BASE_REF, VERIFY_HASHES=1, TYPEDBSL_ARCHIVE_BASE (file://… —
// архивы с диска, для локальной проверки без сети).

import { execFileSync } from 'node:child_process';
import {
    existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndexText, defaultRoot, entryFiles } from './build-index.mjs';
import { contentHash, listFiles } from './lib/content-hash.mjs';
import { readJsonText, repoFromUrl, validateEntry } from './lib/entry.mjs';
import { git } from './lib/git.mjs';

const args = parseArgs(process.argv.slice(2));
const root = args.root ? path.resolve(String(args.root)) : defaultRoot;
const baseRef = normalizeBaseRef(
    typeof args['base-ref'] === 'string' ? args['base-ref'] : (process.env.BASE_REF ?? ''));
const verifyHashes = args['verify-hashes'] === true || process.env.VERIFY_HASHES === '1';

const errors = [];
const warnings = [];

// ── 1. Записи каталога ────────────────────────────────────────────────────────

const entries = [];
for (const file of entryFiles(root)) {
    let entry;
    try {
        entry = JSON.parse(readJsonText(path.join(root, 'packages', file)));
    } catch (error) {
        errors.push(`packages/${file}: не JSON — ${error.message}`);
        continue;
    }
    const checked = validateEntry(entry, file);
    errors.push(...checked.errors);
    warnings.push(...checked.warnings);
    entries.push({ file, name: file.replace(/\.json$/i, ''), entry });
}

// ── 2. Неизменяемость опубликованных версий ─────────────────────────────────

const changedFiles = baseRef ? changedEntries(root, baseRef, errors) : new Set();
if (baseRef) checkImmutability(root, baseRef, changedFiles, entries, errors);

// ── 3. index.json ─────────────────────────────────────────────────────────────

checkIndex(root, errors);

// ── 4. contentHash по архивам коммитов ───────────────────────────────────────

if (verifyHashes) {
    await verifyAllHashes({ entries, only: baseRef ? changedFiles : null, errors });
}

// ── Итог ──────────────────────────────────────────────────────────────────────

for (const warning of warnings) console.log(`предупреждение: ${warning}`);
if (errors.length > 0) {
    for (const error of errors) console.error(`ошибка: ${error}`);
    console.error(`\nПроверка не пройдена: ошибок ${errors.length}.`);
    process.exit(1);
}
const parts = [`записей ${entries.length}`];
if (baseRef) parts.push(`изменено ${changedFiles.size}`);
if (verifyHashes) parts.push('contentHash сверены');
console.log(`Проверка пройдена: ${parts.join(', ')}.`);

// ── Неизменяемость и index ────────────────────────────────────────────────────

/// Файлы записей, изменённые относительно базовой ветки. Сравнение с базой
/// напрямую (не `...HEAD`): в PR рабочее дерево совпадает с HEAD, а локально
/// автор успевает поймать правку ещё до коммита.
function changedEntries(root, baseRef, errors) {
    const commit = git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`],
        { cwd: root, allowFailure: true });
    if (commit === null) {
        errors.push(`базовая ветка '${baseRef}' не найдена — нужен git fetch (проверка неизменяемости пропущена).`);
        return new Set();
    }
    const out = git(['diff', '--name-only', baseRef, '--', 'packages'],
        { cwd: root, allowFailure: true });
    if (out === null) return new Set();
    // Новый файл записи до `git add` в diff не попадает — берём и untracked.
    const untracked = git(['ls-files', '--others', '--exclude-standard', '--', 'packages'],
        { cwd: root, allowFailure: true }) ?? '';
    return new Set(`${out}\n${untracked}`
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.toLowerCase().endsWith('.json'))
        .map((line) => path.posix.basename(line)));
}

/// Опубликованные версии неизменяемы: все версии из базовой ветки должны
/// остаться в записи с теми же commit/path/contentHash/size/files.
function checkImmutability(root, baseRef, changedFiles, entries, errors) {
    for (const file of changedFiles) {
        const oldText = git(['show', `${baseRef}:packages/${file}`],
            { cwd: root, allowFailure: true });
        if (oldText === null) continue;    // запись новая — проверять нечего

        let oldEntry;
        try {
            // BOM в записи (файл правили на Windows) — не повод пропустить проверку.
            oldEntry = JSON.parse(oldText.replace(/^\uFEFF/, ''));
        } catch (error) {
            errors.push(`packages/${file}: запись в базовой ветке не разбирается как JSON ` +
                `(${error.message}) — неизменяемость версий не проверить.`);
            continue;
        }

        const current = entries.find((item) => item.file === file);
        if (current === undefined) {
            errors.push(`packages/${file}: запись удалена — пакеты из каталога не удаляются, версии неизменяемы.`);
            continue;
        }
        for (const [version, oldDetails] of Object.entries(oldEntry.versions ?? {})) {
            const now = current.entry.versions?.[version];
            if (now === undefined) {
                errors.push(`packages/${file}: версия ${version} удалена — версии неизменяемы, ` +
                    'опубликуйте новую версию.');
                continue;
            }
            for (const key of ['commit', 'path', 'contentHash', 'size', 'files']) {
                const before = oldDetails[key] ?? null;
                const after = now[key] ?? null;
                if (before !== after) {
                    errors.push(`packages/${file}: версия ${version} изменена (поле "${key}": ` +
                        `было ${JSON.stringify(before)}, стало ${JSON.stringify(after)}) — ` +
                        'версии в каталоге неизменяемы, опубликуйте новую версию.');
                }
            }
        }
    }
}

/// index.json — производная от packages/*.json: сверяем с build-index.
function checkIndex(root, errors) {
    const indexPath = path.join(root, 'index.json');
    if (!existsSync(indexPath)) {
        errors.push('нет index.json — выполните: node scripts/build-index.mjs');
        return;
    }
    let expected;
    try {
        expected = buildIndexText(root);
    } catch (error) {
        errors.push(`index.json не проверить: ${error.message}`);
        return;
    }
    const actual = readJsonText(indexPath).replace(/\r\n/g, '\n');
    if (actual !== expected) {
        errors.push('index.json не совпадает с packages/*.json — выполните: ' +
            'node scripts/build-index.mjs и закоммитьте результат.');
    }
}

// ── contentHash по архивам GitHub ─────────────────────────────────────────────

/// Проверить contentHash (и число файлов) всех записей или только изменённых.
/// size не сверяем: он посчитан в рабочей копии автора (на Windows CRLF даёт
/// на байт больше), а contentHash нормализует CRLF → LF.
async function verifyAllHashes({ entries, only, errors }) {
    const archiveBase = process.env.TYPEDBSL_ARCHIVE_BASE ?? 'https://codeload.github.com';
    for (const { file, name, entry } of entries) {
        if (only !== null && !only.has(file)) continue;
        const repo = repoFromUrl(entry.repository);
        if (repo === null) {
            errors.push(`packages/${file}: из repository не получить <owner>/<repo> — contentHash не проверить.`);
            continue;
        }
        console.log(`сверка contentHash: ${file} (${repo})`);
        for (const [version, details] of Object.entries(entry.versions ?? {})) {
            if (typeof details?.commit !== 'string' || !/^[0-9a-f]{40}$/.test(details.commit)) continue;
            const problem = await verifyVersionHash(archiveBase, repo, details);
            if (problem !== null) errors.push(`packages/${file}: версия ${version}: ${problem}`);
        }
    }
}

/// Скачать архив коммита, распаковать, посчитать contentHash каталога пакета.
/// Возвращает текст проблемы или null.
async function verifyVersionHash(archiveBase, repo, details) {
    const work = mkdtempSync(path.join(os.tmpdir(), 'typedbsl-registry-'));
    try {
        const zipPath = path.join(work, 'package.zip');
        const downloaded = await downloadArchive(archiveBase, repo, details.commit, zipPath);
        if (downloaded !== null) return downloaded;

        const extractDir = path.join(work, 'src');
        execFileSync('unzip', ['-q', '-o', zipPath, '-d', extractDir],
            { stdio: ['ignore', 'pipe', 'pipe'] });

        const roots = readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.isDirectory());
        if (roots.length !== 1) {
            return `в архиве коммита ожидался один каталог <repo>-<commit>, а их ${roots.length}.`;
        }
        const packageDir = details.path === undefined
            ? path.join(extractDir, roots[0].name)
            : path.join(extractDir, roots[0].name, ...details.path.split('/'));
        if (!existsSync(packageDir)) {
            return `в архиве коммита нет каталога '${details.path}' (поле "path").`;
        }

        const actual = contentHash(packageDir);
        if (actual !== details.contentHash) {
            return `contentHash не совпал: в каталоге ${details.contentHash}, в архиве ${actual} — ` +
                'запись собрана не по этому коммиту или содержимое изменилось ' +
                '(пересчитайте: typedbsl package publish).';
        }
        const files = listFiles(packageDir).length;
        if (details.files !== undefined && details.files !== files) {
            return `число файлов не совпало: в каталоге ${details.files}, в архиве ${files}.`;
        }
        return null;
    } catch (error) {
        return `не удалось проверить архив: ${error.message}`;
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

/// Архив коммита: codeload по http(s) или файл с диска
/// (TYPEDBSL_ARCHIVE_BASE=file://… — проверка без сети). null — скачано.
async function downloadArchive(archiveBase, repo, commit, zipPath) {
    if (archiveBase.startsWith('file://')) {
        const dir = fileURLToPath(archiveBase);
        const local = path.join(dir, ...repo.split('/'), 'zip', commit);
        if (!existsSync(local)) return `нет архива ${local}.`;
        writeFileSync(zipPath, readFileSync(local));
        return null;
    }
    const url = `${archiveBase.replace(/\/+$/, '')}/${repo}/zip/${commit}`;
    const response = await fetch(url);
    if (!response.ok) return `архив ${url} не скачался: HTTP ${response.status}.`;
    writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
    return null;
}

// ── Аргументы ─────────────────────────────────────────────────────────────────

/// Простейший разбор аргументов: --flag, --key value, --key=value.
function parseArgs(argv) {
    const parsed = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('--')) continue;
        const eq = arg.indexOf('=');
        if (eq > 0) parsed[arg.slice(2, eq)] = arg.slice(eq + 1);
        else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) parsed[arg.slice(2)] = argv[++i];
        else parsed[arg.slice(2)] = true;
    }
    return parsed;
}

/// `origin/main` → как есть; пустое или оборванное (`origin/` при пустом
/// github.base_ref) → '' — проверка неизменяемости не выполняется.
function normalizeBaseRef(ref) {
    const value = (ref ?? '').trim();
    if (value.length === 0 || value.endsWith('/')) return '';
    return value;
}
