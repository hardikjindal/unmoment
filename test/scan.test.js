import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { scan } from '../scan.js';

// A small stand-in for Moment's own types, so the tests need no extra package.
const TYPES = `
declare function moment(input?: moment.MomentInput, format?: string): moment.Moment;
declare namespace moment {
    type MomentInput = Moment | Date | string | number | null | undefined;
    interface Moment {
        clone(): Moment; add(n?: number | string | object, unit?: string): Moment; startOf(unit: string): Moment;
        month(): number; month(n: number): Moment; hours(): number; hours(n: number): Moment; utc(): Moment;
        format(pattern?: string): string; isBefore(other?: MomentInput, unit?: string): boolean;
        min(other?: MomentInput): Moment; max(other?: MomentInput): Moment; parseZone(): Moment; creationData(): object;
        parsingFlags(): object; invalidAt(): number; inspect(): string; isDSTShifted(): boolean; lang(name?: string): Moment;
        fromNow(): string; toDate(): Date; valueOf(): number; isValid(): boolean;
    }
    interface Duration { asHours(): number; hours(): number; asMonths(): number; humanize(): string;
        add(n?: number | Duration, unit?: string): Duration; subtract(n?: number, unit?: string): Duration; as(unit: string): number;
        get(unit: string): number; days(): number; weeks(): number; months(): number; abs(): Duration; toJSON(): string; isValid(): boolean; }
    function utc(input?: MomentInput): Moment;
    function duration(n: number, unit?: string): Duration;
    function locale(name?: string): string;
    function lang(name?: string): string;
    function locales(): string[];
    function normalizeUnits(unit: string): string;
    function relativeTimeThreshold(name: string, limit?: number): number | boolean;
    function relativeTimeRounding(round?: (n: number) => number): boolean;
    let parseTwoDigitYear: (text: string) => number;
    let calendarFormat: (a: Moment, b: Moment) => string;
    let version: string;
    const RFC_2822: () => void;
    let defaultFormat: string;
    const HTML5_FMT: { DATETIME_LOCAL: string; DATETIME_LOCAL_SECONDS: string; DATETIME_LOCAL_MS: string; DATE: string;
        TIME: string; TIME_SECONDS: string; TIME_MS: string; WEEK: string; MONTH: string };
    function invalid(): Moment;
    let suppressDeprecationWarnings: boolean;
    let deprecationHandler: ((name: string | null, text: string) => void) | null;
    const tz: { (input: MomentInput, zone: string): Moment; setDefault(zone: string): void; guess(): string };
}
export = moment;`;

const folders = [];
after(() => folders.forEach(folder => fs.rmSync(folder, { recursive: true, force: true })));

function project(files, types = TYPES) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unmoment-'));
    folders.push(root);
    const all = { ...files };
    if (types) {
        all['node_modules/moment/package.json'] = '{"name":"moment","types":"moment.d.ts"}';
        all['node_modules/moment/moment.d.ts'] = types;
    }
    for (const [name, text] of Object.entries(all)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), text);
    }
    return root;
}

const summary = result => result.uses.map(use => `${use.name} ${use.level}`);
const check = (code, expected, name = 'a.ts') =>
    assert.deepEqual(summary(scan(project({ [name]: code }))), expected);

test('finds calls whatever Moment is called or how it is loaded', () => {
    check(`import m from 'moment'; m();`, ['moment() easy']);
    check(`import * as m from 'moment'; m.utc();`, ['moment.utc easy']);
    check(`const m = require('moment'); m().toDate();`, ['toDate easy', 'moment() easy'], 'a.js');
    check(`import m from 'moment'; const other = m; other();`, ['moment() easy']);
});

test('follows Moment values through variables, parameters, files and unions', () => {
    const root = project({
        'a.ts': `import moment from 'moment'; export const now = moment(); export const maybe = (x: boolean) => x ? moment() : null;`,
        'b.ts': `import { now, maybe } from './a'; now.toDate(); maybe(true)?.toDate(); [now].map(x => x.toDate());`
    });
    assert.deepEqual(scan(root).uses.filter(use => use.file === 'b.ts').map(use => use.name), ['toDate', 'toDate', 'toDate']);
});

test('does not report other libraries or plain dates', () => {
    check(`import moment from 'moment'; const list = new Set([1]); list.add(2); new Date().valueOf(); 2 - 1;`, []);
});

test('judges how a Moment is created by the input type', () => {
    check(`import moment from 'moment'; declare const x: any;
        moment(new Date()); moment(5); moment('2026-01-01'); moment(x); moment('1/2/26', 'D/M/YY');`,
    ['moment() easy', 'moment() easy', 'moment() review', 'moment() review', 'moment() hard']);
});

test('warns that months start at 0 when a Moment is made from an array or an object', () => {
    const types = TYPES.replace('type MomentInput = Moment', 'type MomentInput = number[] | object | Moment');
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const parts: [number, number, number], x: any;
        moment([2026, 0, 31]); moment(parts); moment.utc([2026, 0]); moment.tz([2026, 0, 31], 'Asia/Tokyo');
        moment({ year: 2026, month: 0, day: 31 }); moment.tz({ year: 2026, month: 0, day: 31 }, 'Asia/Tokyo'); moment(x);` }, types));
    const starts = ['new Temporal.PlainDateTime(year, month + 1, day).toZonedDateTime(Temporal.Now.timeZoneId())',
        'new Temporal.PlainDateTime(year, month + 1, day).toZonedDateTime(Temporal.Now.timeZoneId())',
        "new Temporal.PlainDateTime(year, month + 1, day).toZonedDateTime('UTC')", 'new Temporal.PlainDateTime(year, month + 1, day).toZonedDateTime(zone)',
        'Temporal.PlainDateTime.from({ year, month: month + 1, day }).toZonedDateTime(Temporal.Now.timeZoneId())',
        'Temporal.PlainDateTime.from({ year, month: month + 1, day }).toZonedDateTime(zone)', 'The input type is unknown'];
    assert.equal(uses.length, starts.length);
    uses.forEach((use, index) => {
        assert.equal(use.level, 'review');
        assert.ok(use.advice.startsWith(starts[index]), use.advice);
    });
});

test('changing a shared Moment needs review, changing a fresh one does not', () => {
    check(`import moment from 'moment'; const a = moment();
        a.add(1, 'day'); a.clone().add(1, 'day'); moment().add(1, 'day'); a.utc(); a.hours(); a.hours(3); moment.utc().startOf('day');`,
    ['moment() easy', 'add review', 'add easy', 'clone easy', 'add easy', 'moment() easy', 'utc review',
        'hours easy', 'hours review', 'startOf easy', 'moment.utc easy']);
    const [, use] = scan(project({ 'a.ts': `import moment from 'moment'; const a = moment(); a.add(1, 'day');` })).uses;
    assert.match(use.advice, /assign the result/);
});

test('checks units, formats and comparison arguments', () => {
    check(`import moment from 'moment'; const a = moment(); const p = String(1);
        a.clone().add(1, 'quarter'); a.clone().startOf('week'); a.format(); a.format('YYYY-MM-DD'); a.format('MMM D'); a.format(p);
        a.isBefore(a); a.isBefore(a, 'week'); a.month();`,
    ['moment() easy', 'add review', 'clone easy', 'startOf review', 'clone easy', 'format review', 'format easy',
        'format review', 'format hard', 'isBefore easy', 'isBefore review', 'month review']);
});

test('gives setters, get() and set() the advice for their argument', () => {
    const types = TYPES.replace('clone(): Moment;', `clone(): Moment; quarter(n?: number): Moment; day(n?: number | string): Moment;
        month(n: string): Moment; get(unit: string): number; set(unit: string | object, n?: number): Moment; utcOffset(n: number, keep?: boolean): Moment;
        week(n?: number): Moment; weekday(n?: number): Moment; toISOString(keep?: boolean): string; add(n: Duration): Moment;`)
        .replace('function duration(n: number,', 'function duration(n: number | string,');
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const d: moment.Duration, unit: string;
        moment().quarter(2); moment().month('June'); moment().day('Monday'); moment().day(1); moment().week(3); moment().weekday(0);
        moment().get('year'); moment().get('date'); moment().get('day'); moment().get('month'); moment().get(unit);
        moment().set('date', 3); moment().set('month', 3); moment().set({ date: 3 });
        moment().utcOffset(330); moment().utcOffset(330, true); moment().toISOString(true);
        moment().add(500); moment().add(d); moment.duration(500); moment.duration(2, 'm'); moment.duration('1:30');` }, types));
    const starts = ['review .with({ month: (n - 1) * 3', 'review .with({ month: n + 1 }).', 'review .add({ days: n - z.dayOfWeek % 7 }). Temporal does not read names',
        'review .add({ days: n - z.dayOfWeek % 7 })', 'review .add({ weeks: n - week })', 'review Depends on the locale. Week from Sunday',
        'easy .year', 'easy .day', 'easy .dayOfWeek % 7', 'review .month - 1', 'review Read the matching',
        'review .with({ day: n })', 'review .with({ month: n + 1 })', 'review .with({ ... })',
        'review .withTimeZone("+05:30")', 'review .toPlainDateTime().toZonedDateTime("+05:30")', 'review .toString({ fractionalSecondDigits: 3',
        'easy .add({ milliseconds: n })', 'review .add(duration)', 'review Temporal.Duration.from({ milliseconds: n })', 'review Temporal.Duration.from({ minutes: n })',
        'review Temporal.Duration.from(text)'];
    const found = uses.filter(use => !['moment()', 'Duration type'].includes(use.name)).map(use => `${use.level} ${use.advice}`);
    assert.equal(found.length, starts.length);
    found.forEach((text, i) => assert.ok(text.startsWith(starts[i]), text));
});

test('gives the start of a week or quarter its own advice', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const unit: string;
        moment().startOf('isoWeek'); moment().startOf('quarter'); moment().startOf('week'); moment().startOf(unit);
        function f(a: moment.Moment) { a.startOf('isoWeek'); }` }));
    const found = uses.filter(use => use.name === 'startOf');
    assert.deepEqual(found.map(use => use.level), ['easy', 'easy', 'review', 'review', 'review']);
    assert.match(found[0].advice, /dayOfWeek - 1 /);
    assert.match(found[1].advice, /% 3, day: 1/);
    assert.match(found[2].advice, /by locale/);
    assert.match(found[3].advice, /not a fixed name/);
    assert.match(found[4].advice, /assign the result/);
});

test('gives diff() the advice for its unit', () => {
    const types = TYPES.replace('clone(): Moment;', 'clone(): Moment; diff(other: MomentInput, unit?: string, exact?: boolean): number;');
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const unit: string;
        const a = moment(), b = moment();
        a.diff(b); a.diff(b, 'ms'); a.diff(b, 'hours'); a.diff(b, 'd'); a.diff(b, 'weeks');
        a.diff(b, 'months'); a.diff(b, 'quarter'); a.diff(b, 'year'); a.diff(b, unit);
        a.diff('2026-01-01', 'days'); a.diff(b, 'hours', true); a.diff(b, 'days', true); a.diff(b, 'ms', true);` }, types));
    const days = 'a.toPlainDateTime().since(b.withTimeZone(a.timeZoneId).toPlainDateTime()';
    const starts = ['easy a.epochMilliseconds - b', 'easy a.epochMilliseconds - b', 'easy Math.trunc((a.epochMilliseconds - b.epochMilliseconds) / 36e5)',
        `easy ${days}).days`, `easy Math.trunc(${days}).days / 7)`, `review ${days}, { largestUnit: 'months' }).months`,
        `review Math.trunc(${days}, { largestUnit: 'months' }).months / 3)`, `review ${days}, { largestUnit: 'years' }).years`, 'review a.since(',
        `review Convert the other value to b, then ${days}).days`, 'review Math.trunc((a.epochMilliseconds', `review ${days}).days. If the third`, 'easy a.epochMilliseconds - b'];
    const found = uses.filter(use => use.name === 'diff').map(use => `${use.level} ${use.advice}`);
    assert.equal(found.length, starts.length);
    found.forEach((text, i) => assert.ok(text.startsWith(starts[i]), text));
});

test('gives comparisons the advice for their unit', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const unit: string;
        const a = moment(), b = moment();
        a.isBefore(b); a.isBefore(b, 'day'); a.isBefore(b, 'month'); a.isBefore(b, 'hour'); a.isBefore(b, 'isoWeek');
        a.isBefore(b, 'week'); a.isBefore(b, unit); a.isBefore('2026-01-01'); a.isBefore('2026-01-01', 'day');` }));
    const day = 'Temporal.PlainDate.compare(a, b.withTimeZone(a.timeZoneId)) < 0';
    const zoned = 'Temporal.ZonedDateTime.compare(a, b) < 0';
    const starts = [`easy ${zoned}`, `easy ${day}`, `easy ${zoned}, after .with({ day: 1 }).startOfDay() on both a and b.withTimeZone(a.timeZoneId)`,
        `easy ${zoned}, after .round({ smallestUnit: 'hour', roundingMode: 'floor' }) on both a and b.withTimeZone(a.timeZoneId)`,
        `easy ${zoned}, after .subtract({ days: z.dayOfWeek - 1 }).startOfDay() on both a and b.withTimeZone(a.timeZoneId)`,
        'review Compare the start', 'review Compare the start', `review Convert the other value to b, then ${zoned}`,
        `review Convert the other value to b, then ${day}`];
    const found = uses.filter(use => use.name === 'isBefore').map(use => `${use.level} ${use.advice}`);
    assert.equal(found.length, starts.length);
    found.forEach((text, i) => assert.ok(text.startsWith(starts[i]), text));
});

test('understands object amounts and rejects fractions', () => {
    check(`import moment from 'moment'; declare const n: number, s: string, o: object;
        moment().add({ day: 1 }); moment().add({ d: -n }); moment().add({ days: 1, hours: 2 }); moment().add({ quarter: 1 });
        moment().add({ days: s }); moment().add({ ...o }); moment().add({ [s]: 1 }); moment().add({ hours: 1.5 }); moment().add(1.5, 'hours');`,
    ['easy', 'easy', 'review', 'review', 'review', 'review', 'review', 'review', 'review'].flatMap(level => [`add ${level}`, 'moment() easy']));
    const [use] = scan(project({ 'a.ts': `import moment from 'moment'; moment().add({ d: 1 });` })).uses;
    assert.equal(use.advice, '.add({ days: n })');
});

test('knows exact formats, and tells duration totals from parts', () => {
    check(`import moment from 'moment'; moment().format('YYYY-MM-DD HH:mm:ss');`, ['format easy', 'moment() easy']);
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const d = moment.duration(1); d.hours(); d.asHours(); d.asMonths();` }));
    assert.deepEqual(uses.slice(1).map(use => use.advice.match(/round|total\S* unit: '\w+'(, relativeTo)?/)[0]),
        ['round', "total({ unit: 'hours'", "total({ unit: 'months', relativeTo"]);
});

test('suggests locale options for named months and weekdays but keeps them under review', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const a = moment();
        a.format('D MMM YYYY'); a.format('MMMM YYYY'); a.format('MMM D');
        a.format('MMM'); a.format('MMMM'); a.format('ddd'); a.format('dddd');
        a.format('Do MMMM');` }));
    const formats = uses.filter(use => use.name === 'format');
    assert.deepEqual(formats.map(use => use.level), Array(8).fill('review'));
    assert.deepEqual(formats.map(use => use.advice.match(/toLocaleString\(locale, ([^)]+)\)/)[1]), [
        "{ day: 'numeric', month: 'short', year: 'numeric' }",
        "{ month: 'long', year: 'numeric' }",
        "{ month: 'short', day: 'numeric' }",
        "{ month: 'short' }",
        "{ month: 'long' }",
        "{ weekday: 'short' }",
        "{ weekday: 'long' }",
        'options'
    ]);
});

test('gives each duration method its own advice', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const d = moment.duration(1); const s = 'x' as string;
        d.add(2, 'h'); d.add(500); d.add(d); d.add(1, s); d.subtract(1, 'month'); d.abs();
        d.days(); d.weeks(); d.months(); d.get('d'); d.get(s); d.as('hours'); d.as('month'); d.as(s); d.toJSON(); d.isValid();` }));
    const calls = uses.filter(use => use.name.startsWith('duration.'));
    assert.deepEqual(calls.map(use => use.level), [...Array(15).fill('review'), 'hard']);
    const starts = ['.add({ hours: n })', '.add({ milliseconds: n })', '.add(other)', '.add({ hours: n })', 'Temporal.Duration cannot subtract months', '.abs()',
        ".round({ largestUnit: 'days' }).days", 'Math.trunc(days / 7)', ".round({ largestUnit: 'years', relativeTo: date }).months",
        ".round({ largestUnit: 'days' }).days", 'Read the matching field', ".total({ unit: 'hours' })", ".total({ unit: 'months', relativeTo: date })",
        '.total({ unit })', '.toString()', 'Temporal throws'];
    calls.forEach((use, i) => assert.ok(use.advice.startsWith(starts[i]), `${use.name}: ${use.advice}`));
});

test('has a rule for each of Moment\'s constants', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; moment(); const f = moment.HTML5_FMT;
        moment.RFC_2822; moment.defaultFormat; moment.defaultFormat = 'x'; moment.invalid();
        const h = moment.HTML5_FMT; [moment.HTML5_FMT.DATETIME_LOCAL, moment.HTML5_FMT.DATETIME_LOCAL_SECONDS,
        moment.HTML5_FMT.DATETIME_LOCAL_MS, moment.HTML5_FMT.DATE, moment.HTML5_FMT.TIME, moment.HTML5_FMT.TIME_SECONDS,
        moment.HTML5_FMT.TIME_MS, moment.HTML5_FMT.WEEK, moment.HTML5_FMT.MONTH];` }));
    assert.deepEqual(summary({ uses }).slice(1), [
        'moment.HTML5_FMT review', 'moment.RFC_2822 hard', 'moment.defaultFormat hard', 'moment.defaultFormat hard', 'moment.invalid hard',
        'moment.HTML5_FMT review', ...['DATETIME_LOCAL', 'DATETIME_LOCAL_SECONDS', 'DATETIME_LOCAL_MS', 'DATE', 'TIME',
            'TIME_SECONDS', 'TIME_MS', 'WEEK', 'MONTH'].map(name => `moment.HTML5_FMT.${name} review`)
    ]);
    assert.ok(uses.every(use => !use.advice.startsWith('No rule') && !use.advice.startsWith('Passed')));
});

test('covers the less common Moment methods', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const a = moment();
        a.min(a); a.max(a); a.parseZone(); moment.utc('x').parseZone(); a.creationData(); a.parsingFlags(); a.invalidAt();
        a.inspect(); a.isDSTShifted(); a.lang('fr');
        moment.lang('fr'); moment.locales(); moment.normalizeUnits('h'); moment.relativeTimeThreshold('s', 40);
        moment.relativeTimeRounding(Math.floor); moment.parseTwoDigitYear = Number; moment.calendarFormat = () => '';
        moment.version; moment.suppressDeprecationWarnings = true; moment.deprecationHandler = null;` }));
    const found = uses.filter(use => !['moment()', 'moment.utc'].includes(use.name));
    assert.deepEqual(found.map(use => `${use.name} ${use.level}`), [
        'min review', 'max review', 'parseZone review', 'parseZone review', 'creationData hard', 'parsingFlags hard', 'invalidAt hard',
        'inspect review', 'isDSTShifted review', 'lang hard',
        'moment.lang hard', 'moment.locales hard', 'moment.normalizeUnits review', 'moment.relativeTimeThreshold hard',
        'moment.relativeTimeRounding hard', 'moment.parseTwoDigitYear review', 'moment.calendarFormat hard',
        'moment.version review', 'moment.suppressDeprecationWarnings review', 'moment.deprecationHandler review'
    ]);
    found.forEach(use => assert.doesNotMatch(use.advice, /No rule yet|without being called/, use.name));
    // The deprecated instance methods do the opposite of their names.
    assert.match(found[0].advice, /LATER/);
    assert.match(found[1].advice, /EARLIER/);
    // parseZone() changes its Moment, which matters only when other code holds it.
    assert.match(found[2].advice, /assign the result/);
    assert.doesNotMatch(found[3].advice, /assign the result/);
});

test('counts component files and leaves out excluded paths', () => {
    const code = `import moment from 'moment'; moment();`;
    const root = project({ 'src/a.ts': code, 'test/b.ts': code, 'spec/c.ts': code, 'src/d.vue': '<script></script>', 'e.svelte': '' });
    assert.equal(scan(root).unread, 2);
    const { files, uses } = scan(root, { exclude: ['test/', 'spec/'] });
    assert.equal(files, 3);
    assert.deepEqual(uses.map(use => use.file), ['src/a.ts']);
});

test('reads the scripts of Vue, Svelte and Astro files at their real position', () => {
    const root = project({
        'App.vue': `<template><p title="moment()">{{ moment() }}</p></template>
<!-- <script>moment()</script> -->
<script>import moment from 'moment'; export default { data: () => ({ now: moment() }) };</script>
<script setup lang="ts" generic="T extends Array<string>">
const at: moment.Moment = moment();
</script>
<style>p { color: red }</style>`,
        'when.svelte': `<script context="module">\r\n  import moment from 'moment';\r\n  export const when = moment();\r\n</script>\r\n<p>it's</p>`,
        'page.astro': `---\nimport moment from 'moment';\nconst day: moment.Moment = moment();\n---\n<script type="application/ld+json">{"a": 1}</script>\n<p>{day}</p><script>import m from 'moment'; m();</script>`,
        'use.ts': `import { when } from './when.svelte'; when.toDate();`
    });
    const found = scan(root).uses.map(use => `${use.file}:${use.line}:${use.column} ${use.name}`);
    assert.deepEqual(found.sort(), [
        'App.vue:3:75 moment()', 'App.vue:5:11 Moment type', 'App.vue:5:27 moment()',
        'page.astro:3:12 Moment type', 'page.astro:3:28 moment()', 'page.astro:6:45 moment()',
        'use.ts:1:44 toDate', 'when.svelte:3:23 moment()'
    ]);
});

test('names the component when Moment is not installed', () => {
    const root = project({ 'App.vue': `<script>import moment from 'moment';</script>` }, null);
    assert.throws(() => scan(root), /App\.vue\.\n/);
});

test('reports operators, types, durations, computed names and unknown methods', () => {
    check(`import moment from 'moment'; const a: moment.Moment = moment(); const k = 'add' as string;
        a < a; +a; (a as any)[k]; a[k as 'add']; moment.duration(2).asHours(); a.fromNow(); moment.locale('fr');`,
    ['Moment type review', 'moment() easy', 'coercion review', 'coercion review', 'computed hard',
        'duration.asHours review', 'moment.duration review', 'fromNow hard', 'moment.locale hard']);
    const plugin = TYPES.replace('clone(): Moment;', 'clone(): Moment; businessDays(): number;');
    const [use] = scan(project({ 'a.ts': `import moment from 'moment'; moment().businessDays();` }, plugin)).uses;
    assert.equal(use.level, 'hard');
    assert.match(use.advice, /No rule yet/);
});

test('finds Moments converted to a Date, number or text without a method call', () => {
    check(`import moment from 'moment';
        function f(a: moment.Moment, b: moment.Moment | string, d: moment.Duration) {
            new Date(a); new Date(b); Math.max(a as any, 1); Math.max(+a, 1); Number(a); String(a); \`\${a} and \${d}\`;
        }`,
    ['Moment type review', 'Moment type review', 'Duration type review', 'new Date() easy', 'new Date() review',
        'coercion review', 'coercion review', 'as text review', 'as text review', 'as text review']);
    check(`const m = require('moment'); const a = m(); Math.min(a, m());`,
        ['moment() easy', 'coercion review', 'coercion review', 'moment() easy'], 'a.js');
    check(`import moment from 'moment'; new Date(); new Date(5); new Date(2026, 1); Math.max(1, 2); String(1); \`\${1}\`;`, []);
});

test('separates nested functions and functions passed without a call', () => {
    check(`import moment from 'moment'; moment.tz.setDefault('UTC'); moment.tz.guess(); moment.tz('2026-01-01', 'UTC');
        [1].map(moment); [1].map(moment.utc); const read = moment().toDate;`,
    ['moment.tz.setDefault hard', 'moment.tz.guess easy', 'moment.tz review', 'moment review', 'moment.utc review',
        'toDate review', 'moment() easy']);
});

test('finds Moment functions that are used by their own name', () => {
    const names = ['moment.utc easy', 'moment.duration review', 'moment.tz.guess easy', 'moment.tz review'];
    const calls = 'utc(); length(1); tz.guess(); tz("2026-01-01", "UTC");';
    check(`import { utc, duration as length, tz } from 'moment'; ${calls}`, names);
    check(`import moment from 'moment'; const { utc, duration: length, tz } = moment; ${calls}`, names);
    check(`const { utc, duration: length, tz } = require('moment'); ${calls}`, names, 'a.js');
    check(`import { utc } from 'moment'; utc().add(1, 'day'); [1].map(utc); export { utc }; type Utc = typeof utc;`,
        ['add easy', 'moment.utc easy', 'moment.utc review', 'moment.utc review']);
    // The same names from elsewhere are not Moment.
    check(`import moment from 'moment'; const { utc } = { utc: () => 1 }; utc(); const o = { duration: 1 }; o.duration;`, []);
});

test('finds Moment functions that are re-exported or put in an object by name', () => {
    const passed = ['moment.utc review', 'moment.duration review'];
    check(`export { utc, duration as length } from 'moment';`, passed);
    check(`import { utc, duration as length } from 'moment'; export { utc as time, length };`, passed);
    check(`import moment from 'moment'; const { utc, duration: length } = moment; export { utc, length };`, passed);
    check(`import { utc, duration as length } from 'moment'; export const dates = { utc, length };`, passed);
    check(`const { utc, duration } = require('moment'); module.exports = { utc, duration };`, passed, 'a.js');
    // Types, and the same names from elsewhere, are not uses.
    check(`export { Moment } from 'moment'; const utc = 1; export { utc }; export const o = { utc };`, []);
});

test('finds places that pass Moment itself on to other code', () => {
    const passes = (code, count, name) => check(code, Array(count).fill('moment review'), name);
    passes(`export { default } from 'moment'; export { default as time } from 'moment'; export * from 'moment'; export * as all from 'moment';`, 4);
    passes(`import moment from 'moment'; export default moment; export { moment }; export { moment as time }; export const o = { moment, time: moment };`, 5);
    passes(`import moment from 'moment'; declare const app: any; app.moment = moment;`, 1);
    passes(`module.exports = require('moment');`, 1, 'a.js');
    passes(`const moment = require('moment'); module.exports = { moment }; exports.time = moment;`, 2, 'a.js');
    passes(`import moment = require('moment'); export = moment;`, 1);
    // A new name in the same file, types, dates and other modules are not.
    passes(`import moment from 'moment'; const m = moment; let n; n = moment; export type { Moment } from 'moment'; export { type Duration } from 'moment';`, 0);
    passes(`import moment from 'moment'; export type { moment }; export type Lib = typeof moment;`, 0);
    passes(`const moment = 1; export { moment }; export const o = { moment }; export * from './b';`, 0);
    check(`import moment from 'moment'; const day = moment(); export { day }; export const o = { day };`, ['moment() easy']);
});

test('follows import aliases from every config file a project can keep them in', () => {
    const code = {
        'src/dates.js': `import moment from 'moment'; export default moment;`,
        'src/a.js': `import moment from '@/dates'; moment().add(1, 'day');`
    };
    const aliases = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } });
    const withBase = JSON.stringify({ compilerOptions: { baseUrl: './src', paths: { '@/*': ['./*'] } } });
    const references = (...paths) => JSON.stringify({ files: [], references: paths.map(path => ({ path })) });
    const finds = configs => assert.deepEqual(summary(scan(project({ ...code, ...configs }))), ['add easy', 'moment() easy', 'moment review']);

    finds({ 'tsconfig.json': aliases });
    finds({ 'jsconfig.json': aliases });
    finds({ 'jsconfig.json': withBase });
    finds({ 'tsconfig.json': references('./tsconfig.app.json'), 'tsconfig.app.json': aliases });
    // With baseUrl, a name needs no alias. Installed packages are still found.
    const base = JSON.stringify({ compilerOptions: { baseUrl: './src' } });
    assert.deepEqual(summary(scan(project({ ...code, 'src/a.js': `import moment from 'dates'; moment();`, 'tsconfig.json': base }))),
        ['moment() easy', 'moment review']);
    // A reference can be a folder, reference others in a circle, or not exist yet.
    finds({ 'tsconfig.json': references('./.nuxt/none.json', './config'), 'config/tsconfig.json': references('..', '../more.json'), 'more.json': aliases });
    finds({ 'tsconfig.json': references('./.nuxt/none.json'), 'jsconfig.json': aliases });
    // The same alias in two configs keeps both targets.
    const elsewhere = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./server/*'] } } });
    finds({ 'tsconfig.json': references('./one.json', './two.json'), 'one.json': elsewhere, 'two.json': aliases });
});

test('reads {moment} in a JSDoc comment as a date, not as the moment function', () => {
    const js = (start, comment, code) => `${start}\n/** ${comment} */\n${code}`;
    const load = `import moment from 'moment';`;
    const finds = (code, expected) => check(code, expected, 'a.js');

    finds(js(load, '@param {moment} day', `function f(day) { day.clone().startOf('day'); day.month(); }`),
        ['startOf easy', 'clone easy', 'month review']);
    finds(js(load, '@param {moment | null} [day]', 'function f(day) { day.add(1, "day"); }'), ['add review']);
    finds(js(load, '@param {moment[]} days', 'function f(days) { days[0].toDate(); }'), ['toDate easy']);
    finds(js(load, '@returns {moment}', 'function f() { return window.day; }\nf().toDate();'), ['toDate easy']);
    finds(js(`const m = require('moment');`, '@type {m}', 'let day;\nfunction f() { day.toDate(); }'), ['toDate easy']);
    finds(`${load}\n/** @type {moment} */ (moment()).add(1, 'day');`, ['add easy', 'moment() easy']);
    // The function itself, and a type of the same name from elsewhere, stay what they are.
    finds(js(load, '@type {typeof moment}', 'let lib;\nfunction f() { lib.utc(); lib(); }'), ['moment.utc easy', 'moment() easy']);
    finds(js('', '@typedef {{ month(): number }} moment', '/** @param {moment} day */\nfunction f(day) { day.month(); }'), []);
});

test('moment.utc(date) moves the date to UTC, while moment(date) only copies it', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const day = moment(); moment(day); moment.utc(day);` }));
    assert.deepEqual(uses.slice(1).map(use => use.advice), ['Not needed: Temporal objects never change', ".withTimeZone('UTC')"]);
});

test('a value that is only sometimes a Moment needs review', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment';
        function f(a: moment.Moment, b: moment.Moment | null, c: moment.MomentInput, d?: moment.Moment) {
            moment(a); moment(b); moment.utc(c); moment(d); a.isBefore(a); a.isBefore(b); a.isBefore(d); b?.toDate();
        }` }));
    assert.deepEqual(summary({ uses }).filter(use => !use.startsWith('Moment type')), ['moment() easy', 'moment() review', 'moment.utc review',
        'moment() review', 'isBefore easy', 'isBefore review', 'isBefore review', 'toDate easy']);
});

test('moment.tz(value, zone) is judged by the type of the value', () => {
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; const day = moment();
        moment.tz(day, 'UTC'); moment.tz(new Date(), 'UTC'); moment.tz(5, 'UTC'); moment.tz('2026-01-01', 'UTC');` }));
    assert.deepEqual(uses.slice(1).map(use => `${use.level} ${use.advice.split('(')[0]}`), [
        'easy .withTimeZone', 'easy date.toTemporalInstant', 'easy Temporal.Instant.fromEpochMilliseconds', 'review Temporal.PlainDateTime.from'
    ]);
});

test('warns about local digits only for locales that can have them', () => {
    const types = TYPES.replace('clone(): Moment;', 'clone(): Moment; locale(name?: string): Moment;');
    const { uses } = scan(project({ 'a.ts': `import moment from 'moment'; declare const name: string;
        moment.locale('ar'); moment.locale('ar-SA'); moment.lang('hi'); moment.locale(name); moment().locale('pa-in'); moment().lang('fa');
        moment.locale(); moment.locale('en'); moment.locale('ar-ly'); moment.locale('ku-kmr'); moment.locale('tab'); moment().locale('fr');` }, types));
    const found = uses.filter(use => use.name !== 'moment()');
    assert.ok(found.every(use => use.level === 'hard'));
    assert.deepEqual(found.map(use => use.advice.includes('local digits')), [...Array(6).fill(true), ...Array(6).fill(false)]);
});

test('reports loading a locale file, which sets the locale', () => {
    const { uses } = scan(project({ 'a.js': `import 'moment/locale/hi'; import ar from 'moment/dist/locale/ar.js'; require('moment/locale/' + name);
        import(\`moment/locale/\${name}.js\`); require('moment/locale/de'); import 'moment/locale/ar-dz.js';
        import 'moment/min/locales'; import './moment/locale/hi'; mock('moment/locale/hi'); require();` }));
    assert.deepEqual(summary({ uses }), Array(6).fill('moment/locale hard'));
    assert.deepEqual(uses.map(use => use.advice.includes('local digits')), [true, true, true, true, false, false]);
    assert.deepEqual([uses[0].line, uses[0].column], [1, 8]);
});

test('lists likely Moment calls of unknown type separately', () => {
    const { uses, unsure } = scan(project({ 'a.js': `import moment from 'moment'; export const f = day => day.startOf('week');` }));
    assert.equal(uses.length, 0);
    assert.deepEqual(unsure, [{ file: 'a.js', line: 1, column: 58, name: 'startOf' }]);
});

test('skips installed and built files, and gives exact positions', () => {
    const code = `import moment from 'moment';\n\nmoment();`;
    const { files, uses } = scan(project({ 'src/a.jsx': code, 'dist/a.js': code, '.cache/a.js': code, 'a.min.js': code }));
    assert.equal(files, 1);
    assert.deepEqual([uses[0].file, uses[0].line, uses[0].column], ['src/a.jsx', 3, 1]);
});

test('refuses to guess when Moment is not installed', () => {
    const root = project({ 'a.js': `const moment = require('moment');` }, null);
    assert.throws(() => scan(root), /not installed for 1 files/);
    assert.equal(scan(project({ 'a.js': '1;' }, null)).uses.length, 0);
});

test('command line: counts uses per folder, two folders deep', () => {
    const code = `import moment from 'moment'; moment();`;
    const run = files => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../cli.js'), 'scan', project(files)], { encoding: 'utf8' }).stdout;
    const output = run({ 'a.js': code, 'src/b.js': `${code} moment().fromNow(); moment();`, 'src/ui/c.js': `${code} moment();`, 'src/ui/deep/d.js': code });
    assert.deepEqual(output.split(/^folder.*\n/m)[1].split('\n\n')[0].split('\n').map(line => line.trim().split(/ +/)),
        [['src', '3', '1'], ['src/ui', '3'], ['.', '1']]);
    // One folder would only repeat the totals.
    assert.doesNotMatch(run({ 'src/a.js': code }), /^folder/m);
});

test('command line: summary, list, JSON, errors, and no file changes', () => {
    const code = `import moment from 'moment'; moment().fromNow();`;
    const root = project({ 'a.js': code });
    const run = (...args) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../cli.js'), ...args], { encoding: 'utf8' });

    assert.match(run('scan', root).stdout, /2 Moment uses in 1 of 1 files[\s\S]*easy +1 +50%[\s\S]*fromNow/);
    assert.match(run('scan', root, '--list').stdout, /a\.js:1:39 {2}hard {2}fromNow\n.*RelativeTimeFormat/);
    assert.equal(JSON.parse(run('scan', root, '--json').stdout).uses.length, 2);
    assert.match(run('scan', root, '--exclude', 'a.js', '--exclude', 'x').stdout, /^0 Moment uses/);
    assert.equal(run('scan', path.join(root, 'missing')).status, 1);
    assert.equal(run('scna').status, 2);
    assert.equal(run('scan', '--nope').status, 2);
    assert.equal(run('--help').status, 0);
    assert.equal(fs.readFileSync(path.join(root, 'a.js'), 'utf8'), code);
    assert.deepEqual(fs.readdirSync(root).sort(), ['a.js', 'node_modules']);
});
