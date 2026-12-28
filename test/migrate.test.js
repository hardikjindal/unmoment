import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

// Runs the Temporal lines of docs/migrate.md. The Moment lines are left out, because Moment is not installed here.
const guide = fs.readFileSync(new URL('../docs/migrate.md', import.meta.url), 'utf8');
const blocks = [...guide.matchAll(/^```js\n(.*?)^```/gms)].map(match => match[1]);

test('the migration guide gives the results it shows', { skip: !globalThis.Temporal && 'needs Temporal' }, () => {
    let checked = 0;
    const check = (value, expected) => {
        assert.equal(String(value), expected);
        checked++;
    };
    for (const block of blocks) {
        const code = block
            .replace(/^.*moment[.(].*$|^m\..*$/gm, '')
            .replace(/^(.*); \/\/ (.*)$/gm, (line, expression, expected) => `check(${expression}, ${JSON.stringify(expected)});`);
        new Function('check', code)(check);
    }
    assert.equal(checked, guide.match(/^(?!.*moment[.(]|m\.).*; \/\/ /gm).length);
});
