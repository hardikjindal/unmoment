# unmoment

**unmoment is a command-line tool that helps you move from [Moment.js](https://momentjs.com) to `Temporal`, JavaScript's built-in date API.** It finds every Moment use in a JavaScript or TypeScript project, rates how hard each one is to replace, and suggests the `Temporal` code.

It only reads your code. It never changes a file.

> New project, version 0.6.0. `Temporal` is in current Chrome and Firefox and in Node 26. Check support for the browsers you need.

## Use

Run your package install first, because unmoment reads Moment's types to find dates held in variables.

```
npx @hardikjindal/unmoment scan path/to/project
```

```
188 Moment uses in 26 of 620 files
  easy      90   48%  direct equivalent
  review    68   36%  needs a person to check
  hard      30   16%  no direct equivalent
```

It then counts the uses per Moment method and per folder, up to two folders deep.

Add `--list` to see each use with its file, line and advice, or `--json` for other tools. Use `--exclude /test/` to leave out paths that contain that text.

## What the levels mean

| Level | Meaning | Example |
|---|---|---|
| easy | There is a direct equivalent | `toDate()`, `add(1, 'day')` on a new Moment |
| review | There is an equivalent, but check something first | `add(1, 'day')` on a variable: Moment changes it, `Temporal` returns a new value |
| hard | `Temporal` has no equivalent, or the code cannot be read reliably | `fromNow()`, parsing with a custom format |

"Easy" is about one call. A variable passed between files still has to be moved everywhere at once.

## Questions

**Can Temporal replace Moment.js?**
For most code, yes. In five open-source projects, unmoment found a direct `Temporal` equivalent for 74% of 4,919 Moment uses. Another 22% needed a check, and 4% had no direct equivalent. The hardest parts are custom-format parsing, `fromNow()` and locale settings.

**Does unmoment rewrite my code?**
No. It only reports. That keeps it safe to run on any project.

**How does it find Moment values in variables?**
It uses the TypeScript type checker, which also understands plain JavaScript. A text search for `moment(` misses those.

**How do I replace a certain Moment call?**
The [migration guide](docs/migrate.md) shows tested before and after code for parsing, formatting, comparing, time zones and more.

## Limits

- **Values with no known type.** Plain JavaScript often hides types. Likely Moment calls are listed separately, and some can be missed.
- **The repeated hour when clocks go back.** If a result lands in it, `Temporal` picks the first one by default, while Moment can pick the second.
- **Local digits.** In 18 of Moment's locales, such as Arabic and Hindi, `format()` writes local digits, even for `YYYY-MM-DD`. `Temporal`'s `.toString()` writes 0 to 9. The advice for `locale()` says so, but importing a file such as `moment/locale/hi` also sets the locale and is not reported.
- **Very old or very large dates and locale output** were not compared.
- **Templates in `.vue`, `.svelte` and `.astro` files** are not read. Their scripts are.
- **Speed.** Most projects take seconds. One with 7,000 files took about a minute.

## How the advice was checked

Most "easy" replacements were compared with Moment on hundreds of dates in seven time zones, including clock changes and leap days. The only differences were in the repeated hour described above. Please still test your own code after changing it.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). Advice for each Moment method lives in `rules.js`. A method without a rule shows "No rule yet" and makes a good first contribution.

## License

MIT
