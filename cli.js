#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { scan } from './scan.js';

const HELP = `Usage: unmoment scan [folder] [--list] [--json] [--exclude <text>]

Finds every Moment.js use and says how hard it is to move to Temporal.
It never changes your files.

  --list   show every use with its file and line
  --json   print the full result as JSON
  --exclude <text>
           leave out paths that contain the text, such as /test/. Can be repeated`;

let parsed;
try {
    parsed = parseArgs({
        allowPositionals: true,
        options: { list: { type: 'boolean' }, json: { type: 'boolean' }, exclude: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } }
    });
} catch (error) {
    fail(error.message);
}

const { values, positionals: [command, folder = '.', ...extra] } = parsed;
if (values.help) {
    console.log(HELP);
} else if (command !== 'scan' || extra.length) {
    fail(command ? 'Unknown command.' : 'Missing command.');
} else {
    try {
        if (process.stderr.isTTY) console.error('Scanning. Projects with thousands of files can take a minute.');
        const result = scan(folder, { exclude: values.exclude });
        console.log(values.json ? JSON.stringify(result, null, 2) : report(result, values.list));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

function fail(message) {
    console.error(`${message}\n\n${HELP}`);
    process.exit(2);
}

function report({ files, uses, unsure, unread }, list) {
    const lines = [`${uses.length} Moment uses in ${new Set(uses.map(use => use.file)).size} of ${files} files`];
    const labels = { easy: 'direct equivalent', review: 'needs a person to check', hard: 'no direct equivalent' };
    for (const [level, label] of Object.entries(labels)) {
        const count = uses.filter(use => use.level === level).length;
        const share = uses.length ? Math.round(count / uses.length * 100) : 0;
        lines.push(`  ${level.padEnd(6)} ${String(count).padStart(5)}  ${String(share).padStart(3)}%  ${label}`);
    }

    if (list) {
        for (const use of uses) lines.push('', `${use.file}:${use.line}:${use.column}  ${use.level}  ${use.name}`, `    ${use.advice}`);
    } else {
        lines.push(...table('use', group(uses, use => use.name)));
        const byFolder = group(uses, use => use.file.split('/').slice(0, -1).slice(0, 2).join('/') || '.');
        if (byFolder.size > 1) lines.push(...table('folder', byFolder));
        if (uses.length) lines.push('', 'Run again with --list for files, lines and advice.');
    }

    if (unsure.length) {
        lines.push('', `${unsure.length} more calls look like Moment, but their type is unknown:`);
        lines.push(...unsure.slice(0, list ? undefined : 5).map(use => `  ${use.file}:${use.line}:${use.column}  ${use.name}`));
        if (!list && unsure.length > 5) lines.push(`  and ${unsure.length - 5} more`);
    }
    if (unread) lines.push('', `Only the scripts were read in ${unread} .vue, .svelte or .astro files, not the templates.`);
    return lines.join('\n');
}

function group(uses, keyOf) {
    const groups = new Map();
    for (const use of uses) groups.set(keyOf(use), [...(groups.get(keyOf(use)) || []), use]);
    return groups;
}

function table(title, groups) {
    const width = Math.max(title.length + 1, ...[...groups.keys()].map(name => name.length));
    const rows = [...groups].sort((a, b) => b[1].length - a[1].length).map(([name, members]) => {
        const count = level => String(members.filter(use => use.level === level).length || '').padStart(6);
        return `${name.padEnd(width)} ${count('easy')} ${count('review')} ${count('hard')}`;
    });
    return ['', `${title.padEnd(width)}   easy review   hard`, ...rows];
}
