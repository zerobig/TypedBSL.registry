#!/usr/bin/env node
// Самопроверка портов из TypedBSL: contentHash и сравнение версий должны
// совпадать с C#-компилятором — иначе CI каталога отвергнет корректную запись.
// Эталоны contentHash посчитаны TypedBsl.Compiler.Packages.ContentHash.
//
// Запуск: node scripts/self-test.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentHash } from './lib/content-hash.mjs';
import { compareSemVer, isValidVersion, latestVersion, parseSemVer } from './lib/entry.mjs';

const H = (hex) => `sha256:${hex}`;

const hashCases = [
    {
        name: 'empty каталог — sha256 от нуля байт',
        files: {},
        expected: H('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'),
    },
    {
        name: 'один файл',
        files: { 'typedbsl.json': '{ "version": 2, "modules": [] }' },
        expected: H('ab7eb8b21da83768eba9e812a54ce7f80c00cb0e43b878f044a0cb55a16e40c1'),
    },
    {
        name: 'вложенный каталог + порядок путей',
        files: {
            'src/Zod.tbsl': 'Функция A() КонецФункции\n',
            'typedbsl.json': '{ "version": 2, "modules": [] }',
        },
        expected: H('bc9f36d59f24f0f2355e80ebdc1829794568835b4d43f1637439e4b05b44320c'),
    },
    {
        name: 'CRLF нормализуется к LF (тот же хеш)',
        files: {
            'src/Zod.tbsl': 'Функция A() КонецФункции\r\n',
            'typedbsl.json': '{ "version": 2, "modules": [] }',
        },
        expected: H('bc9f36d59f24f0f2355e80ebdc1829794568835b4d43f1637439e4b05b44320c'),
    },
    {
        name: 'кириллица в пути',
        files: { 'общее/Ядро/Типы.tbsl': 'Функция A() КонецФункции\n' },
        expected: H('fea37c83449510d538a0cfb8df6b3500eeb9f0879e1c980dd4d3f5494978895b'),
    },
];

let failed = 0;

for (const testCase of hashCases) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'typedbsl-registry-selftest-'));
    try {
        for (const [relative, content] of Object.entries(testCase.files)) {
            const full = path.join(root, ...relative.split('/'));
            mkdirSync(path.dirname(full), { recursive: true });
            writeFileSync(full, content, 'utf8');
        }
        const actual = contentHash(root);
        if (actual !== testCase.expected) {
            failed++;
            console.error(`✗ contentHash: ${testCase.name}\n  ожидалось ${testCase.expected}\n  получено  ${actual}`);
        } else {
            console.log(`✓ contentHash: ${testCase.name}`);
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

// Порядок версий — как SemVer.CompareTo в C# (числа, а не строки: 0.10.0 > 0.9.0).
const versionCases = [
    { name: '0.10.0 > 0.9.0', left: '0.10.0', right: '0.9.0', sign: 1 },
    { name: '0.5.0 > 0.5.0-beta', left: '0.5.0', right: '0.5.0-beta', sign: 1 },
    { name: '0.5.0-beta.2 < 0.5.0-beta.10', left: '0.5.0-beta.2', right: '0.5.0-beta.10', sign: -1 },
    { name: '0.5.0-beta < 0.5.0-beta.1', left: '0.5.0-beta', right: '0.5.0-beta.1', sign: -1 },
    { name: '1.0.0-alpha < 1.0.0-beta', left: '1.0.0-alpha', right: '1.0.0-beta', sign: -1 },
];
for (const testCase of versionCases) {
    const result = compareSemVer(parseSemVer(testCase.left), parseSemVer(testCase.right));
    const sign = Math.sign(result);
    if (sign !== testCase.sign) {
        failed++;
        console.error(`✗ версии: ${testCase.name} (получено ${sign})`);
    } else {
        console.log(`✓ версии: ${testCase.name}`);
    }
}

const latestCases = [
    { versions: ['0.5.0', '0.6.0-beta', '0.4.0'], expected: '0.5.0' },
    { versions: ['0.5.0-beta', '0.6.0-beta'], expected: '0.6.0-beta' },
    { versions: ['1.2.3'], expected: '1.2.3' },
    { versions: [], expected: null },
];
for (const testCase of latestCases) {
    const actual = latestVersion(testCase.versions);
    if (actual !== testCase.expected) {
        failed++;
        console.error(`✗ latest(${JSON.stringify(testCase.versions)}): ожидалось ${testCase.expected}, получено ${actual}`);
    } else {
        console.log(`✓ latest(${JSON.stringify(testCase.versions)}) = ${actual}`);
    }
}

if (isValidVersion('1.0') || isValidVersion('01.0.0')) {
    failed++;
    console.error('✗ isValidVersion принимает неканоническую версию');
}

if (failed > 0) {
    console.error(`\nСамопроверка не пройдена: ошибок ${failed}.`);
    process.exit(1);
}
console.log('\nСамопроверка пройдена.');
