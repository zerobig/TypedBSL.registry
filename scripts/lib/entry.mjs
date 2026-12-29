// Правила записи каталога (packages/<имя>.json): имя пакета, версии и адрес
// репозитория. Сравнение версий — порт TypedBsl.Compiler.Packages.SemVer;
// схема-валидатор свой, без npm-зависимостей: каталог должен проверяться в CI
// без установки пакетов.

import { readFileSync } from 'node:fs';
import { compareOrdinal } from './content-hash.mjs';

/// Имя пакета как сегмент пути (PackageLayout.IsValidPackageName в C#):
/// буквы/цифры (Unicode), '-', '_', '.', до 100 символов, без точки по краям.
export function isValidPackageName(name) {
    if (typeof name !== 'string') return false;
    if (name.length === 0 || name.length > 100) return false;
    if (name.startsWith('.') || name.endsWith('.')) return false;
    return /^[\p{L}\p{N}_.-]+$/u.test(name);
}

/// Канонический SemVer версии в каталоге: MAJOR.MINOR.PATCH[-pre], без
/// ведущих нулей и build-метаданных (`1.2.3+sha` — не ключ каталога).
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

export function parseSemVer(text) {
    if (typeof text !== 'string') return null;
    const match = SEMVER_RE.exec(text);
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        preRelease: match[4] ?? null,
    };
}

export function isValidVersion(text) {
    return parseSemVer(text) !== null;
}

/// Сравнение версий как SemVer.CompareTo в C#: 0.5.0 > 0.5.0-beta, числовые
/// идентификаторы pre-release меньше нечисловых.
export function compareSemVer(left, right) {
    for (const part of ['major', 'minor', 'patch']) {
        if (left[part] !== right[part]) return left[part] - right[part];
    }
    if (left.preRelease === null && right.preRelease === null) return 0;
    if (left.preRelease === null) return 1;
    if (right.preRelease === null) return -1;

    const a = left.preRelease.split('.');
    const b = right.preRelease.split('.');
    const shared = Math.min(a.length, b.length);
    for (let i = 0; i < shared; i++) {
        const result = compareIdentifier(a[i], b[i]);
        if (result !== 0) return result;
    }
    return a.length - b.length;
}

function compareIdentifier(left, right) {
    const leftIsNumber = /^\d+$/.test(left);
    const rightIsNumber = /^\d+$/.test(right);
    if (leftIsNumber && rightIsNumber) return Number(left) - Number(right);
    if (leftIsNumber) return -1;
    if (rightIsNumber) return 1;
    return compareOrdinal(left, right);
}

/// Версия для `latest` в index.json: последняя стабильная, а если стабильных
/// нет — последняя pre-release (так же выбирает версию PackageInstaller:
/// `package add` без версии берёт именно её).
export function latestVersion(versionKeys) {
    let bestStable = null;
    let bestAny = null;
    for (const key of versionKeys) {
        const version = parseSemVer(key);
        if (version === null) continue;
        if (bestAny === null || compareSemVer(version, bestAny.version) > 0) {
            bestAny = { key, version };
        }
        if (version.preRelease === null
            && (bestStable === null || compareSemVer(version, bestStable.version) > 0)) {
            bestStable = { key, version };
        }
    }
    return (bestStable ?? bestAny)?.key ?? null;
}

/// `https://github.com/zerobig/zod-1c(.git)` → `zerobig/zod-1c` (RepoFromUrl в
/// PackageInstaller); null — адрес не годится.
export function repoFromUrl(repository) {
    let url = (repository ?? '').trim().replace(/\/+$/, '');
    if (url.toLowerCase().endsWith('.git')) url = url.slice(0, -4);
    let pathPart;
    try {
        pathPart = new URL(url).pathname;
    } catch {
        return null;
    }
    const parts = pathPart.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    return parts[parts.length - 2] + '/' + parts[parts.length - 1];
}

/// Текст JSON-файла без BOM и с LF: файлы каталога правят и на Windows, а
/// JSON.parse BOM не переваривает.
export function readJsonText(filePath) {
    return readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
}

export const ALLOWED_ENTRY_KEYS = ['name', 'description', 'repository', 'versions'];
export const ALLOWED_VERSION_KEYS = ['commit', 'path', 'contentHash', 'size', 'files'];

const COMMIT_RE = /^[0-9a-f]{40}$/;
const CONTENT_HASH_RE = /^sha256:[0-9a-f]{64}$/;
const REPOSITORY_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/// Проверка записи по правилам из schemas/package-entry.schema.json.
/// Возвращает { errors, warnings }: ошибки — PR не пройдёт CI, предупреждения
/// не блокируют.
export function validateEntry(entry, fileName) {
    const errors = [];
    const warnings = [];
    const fail = (message) => errors.push(`${fileName}: ${message}`);

    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        fail('запись должна быть JSON-объектом.');
        return { errors, warnings };
    }

    for (const key of Object.keys(entry)) {
        if (!ALLOWED_ENTRY_KEYS.includes(key))
            fail(`недопустимое поле '${key}' (разрешены: ${ALLOWED_ENTRY_KEYS.join(', ')}).`);
    }

    if (typeof entry.name !== 'string' || entry.name.length === 0) {
        fail('не задано имя пакета (поле "name").');
    } else {
        if (!isValidPackageName(entry.name))
            fail(`имя пакета '${entry.name}' не годится: буквы, цифры, '-', '_', '.', до 100 символов, без точки по краям.`);
        const expected = fileName.replace(/\.json$/i, '');
        if (entry.name !== expected)
            fail(`поле "name" ('${entry.name}') не совпадает с именем файла ('${expected}').`);
    }

    if (typeof entry.description !== 'string') {
        fail('не задано описание (поле "description", строка).');
    } else if (entry.description.trim().length === 0) {
        warnings.push(`${fileName}: описание пакета пустое — его показывают package search и package list.`);
    }

    if (typeof entry.repository !== 'string' || !REPOSITORY_RE.test(entry.repository)) {
        fail('поле "repository" должно быть адресом вида https://github.com/<owner>/<repo>.');
    }

    if (entry.versions === null || typeof entry.versions !== 'object' || Array.isArray(entry.versions)) {
        fail('не заданы версии (поле "versions", объект «версия → данные»).');
        return { errors, warnings };
    }

    const versions = Object.entries(entry.versions);
    if (versions.length === 0) fail('в записи нет ни одной версии.');

    for (const [version, details] of versions) {
        if (!isValidVersion(version)) {
            fail(`ключ версии '${version}' — не SemVer (ожидается MAJOR.MINOR.PATCH[-pre], без ведущих нулей).`);
            continue;
        }
        if (details === null || typeof details !== 'object' || Array.isArray(details)) {
            fail(`версия ${version}: ожидается объект с commit и contentHash.`);
            continue;
        }
        for (const key of Object.keys(details)) {
            if (!ALLOWED_VERSION_KEYS.includes(key))
                fail(`версия ${version}: недопустимое поле '${key}' (разрешены: ${ALLOWED_VERSION_KEYS.join(', ')}).`);
        }
        if (typeof details.commit !== 'string' || !COMMIT_RE.test(details.commit))
            fail(`версия ${version}: "commit" должен быть SHA-1 коммита (40 hex, нижний регистр).`);
        if (typeof details.contentHash !== 'string' || !CONTENT_HASH_RE.test(details.contentHash))
            fail(`версия ${version}: "contentHash" должен быть вида sha256:<64 hex> (его считает typedbsl package publish).`);
        if (details.path !== undefined) {
            if (typeof details.path !== 'string' || details.path.length === 0
                || details.path.startsWith('/') || details.path.includes('\\')
                || details.path.split('/').includes('..')) {
                fail(`версия ${version}: "path" — относительный путь внутри репозитория (через '/', без '..').`);
            }
        }
        for (const key of ['size', 'files']) {
            const value = details[key];
            if (value !== undefined && (!Number.isInteger(value) || value < 0))
                fail(`версия ${version}: "${key}" должно быть целым неотрицательным числом.`);
        }
    }

    return { errors, warnings };
}
