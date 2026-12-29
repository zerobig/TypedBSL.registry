// Тонкая обёртка над git: неизменяемость версий проверяется по истории PR
// (git diff/show), поэтому git нужен и в CI, и локально.

import { execFileSync } from 'node:child_process';

/// Вывод команды git (stdout строкой). `allowFailure` — вернуть null вместо
/// исключения: «записи не было в базовой ветке» — это не ошибка.
export function git(args, { cwd, allowFailure = false } = {}) {
    try {
        return execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        if (allowFailure) return null;
        const detail = (error.stderr ?? '').toString().trim() || error.message;
        throw new Error(`git ${args.join(' ')}: ${detail}`);
    }
}
