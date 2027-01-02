# Contributing

Bug reports, fixes and new rules are welcome.

## Set up

You need Node 22 or later.

```
npm install
npm test
node cli.js scan path/to/project
```

There is no build step.

## Where things are

| File | Does |
|---|---|
| `rules.js` | Decides the level and advice for each Moment method |
| `scan.js` | Finds Moment uses with the TypeScript type checker |
| `typescript7.js` | Lets `scan.js` run on TypeScript 7, which has a new compiler API |
| `cli.js` | Reads arguments and prints the report |

## Add or improve a rule

This is a good first contribution. A method without a rule shows "No rule yet".

1. Find the method in the [Moment docs](https://momentjs.com/docs/) and its closest match in the [Temporal docs](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal).
2. Add an entry to `rules.js`. A rule gets the call's arguments and returns a level and one line of advice.
3. Choose the level:
   - `easy`: the replacement gives the same result. Compare both across month ends, leap years, clock changes and a few time zones, and say in the pull request what you compared.
   - `review`: a replacement exists, but results can differ or someone must choose.
   - `hard`: `Temporal` has no equivalent.
4. Add a test in `test/scan.test.js`. If the method is missing from the small set of types at the top of that file, add it there.

When unsure, choose `review`. Wrong "easy" advice causes wrong dates.

## Before you open a pull request

- **The scanner must never change the files it reads.**
- **Add no dependencies** without agreeing on it in an issue.
- **Keep the pull request to one change.**

Only submit code you have the right to share. It is released under the MIT license.
