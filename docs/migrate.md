# Moving from Moment.js to Temporal

Short answers with code for the most common changes. Each comment shows the result of its line. The Moment and `Temporal` lines were run side by side, and the project's tests run the `Temporal` lines again.

To find every place in your project that needs a change, run `npx @hardikjindal/unmoment scan path/to/project`.

## Which Temporal type replaces a Moment?

Moment has one type for everything. `Temporal` asks you to say what the value means.

| Your value | Use | Example |
|---|---|---|
| A day, such as a birthday or due date | `Temporal.PlainDate` | `2026-03-10` |
| A date and time without a time zone | `Temporal.PlainDateTime` | `2026-03-10T09:30` |
| A date and time in a place | `Temporal.ZonedDateTime` | `2026-03-10T09:30+05:30[Asia/Kolkata]` |
| An exact moment, such as a log time | `Temporal.Instant` | `2026-03-10T04:00:00Z` |
| A length of time | `Temporal.Duration` | `PT1H30M` |

`Temporal.ZonedDateTime` is the closest to a Moment. `Temporal.PlainDate` is usually better when only the day matters, because no time zone can move it to another day.

## Can I use Temporal today?

It is in current Chrome and Firefox and in Node 26. See [MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal) for the latest browser support. For other browsers you need a polyfill, such as [`@js-temporal/polyfill`](https://www.npmjs.com/package/@js-temporal/polyfill) or [`temporal-polyfill`](https://www.npmjs.com/package/temporal-polyfill).

## Can I move one file at a time?

Yes. Both libraries can run together. Where changed code meets old code, convert the value:

```js
const date = new Date('2026-03-10T04:00:00Z');
const zoned = date.toTemporalInstant().toZonedDateTimeISO('Asia/Kolkata');
zoned.toString(); // 2026-03-10T09:30:00+05:30[Asia/Kolkata]
new Date(zoned.epochMilliseconds).toISOString(); // 2026-03-10T04:00:00.000Z
```

`new Date(zoned.epochMilliseconds)` also works as input to `moment()`.

## How do I get the current time?

- `moment()` becomes `Temporal.Now.zonedDateTimeISO()`.
- `moment.utc()` becomes `Temporal.Now.zonedDateTimeISO('UTC')`.
- For today's date alone, use `Temporal.Now.plainDateISO()`.

## Why did my code stop adding days?

Moment changes the value itself. `Temporal` never does, so keep the result:

```js
const m = moment('2026-01-31');
m.add(1, 'day');
m.format('YYYY-MM-DD'); // 2026-02-01

let day = Temporal.PlainDate.from('2026-01-31');
day = day.add({ days: 1 });
day.toString(); // 2026-02-01
```

Unit names are plural in `add` and `subtract`, and amounts must be whole numbers. Both libraries stop at the end of a shorter month:

```js
moment('2026-01-31').add(1, 'month').format('YYYY-MM-DD'); // 2026-02-28
Temporal.PlainDate.from('2026-01-31').add({ months: 1 }).toString(); // 2026-02-28
```

## Why is my month wrong by one?

Moment counts months from 0. `Temporal` counts from 1.

```js
moment('2026-03-10').month(); // 2
Temporal.PlainDate.from('2026-03-10').month; // 3
```

Sunday also changes: Moment's `day()` gives 0 and `Temporal`'s `dayOfWeek` gives 7.

```js
moment('2026-03-08').day(); // 0
Temporal.PlainDate.from('2026-03-08').dayOfWeek; // 7
```

## How do I parse a date?

`Temporal` reads ISO text only. For another format, take the text apart yourself:

```js
moment('10/03/2026', 'DD/MM/YYYY').format('YYYY-MM-DD'); // 2026-03-10

const [d, month, year] = '10/03/2026'.split('/').map(Number);
Temporal.PlainDate.from({ year, month, day: d }, { overflow: 'reject' }).toString(); // 2026-03-10
```

Keep `overflow: 'reject'`. Without it, 31 February quietly becomes 28 February.

## How do I replace isValid()?

`Temporal` throws a `RangeError` for a bad date instead of making an invalid value. Check where the value is created:

```js
moment('2026-02-30').isValid(); // false

const parseDate = text => {
    try { return Temporal.PlainDate.from(text); } catch { return null; }
};
parseDate('2026-02-30'); // null
```

## How do I format a date?

`Temporal` has no format tokens. Use `toString()` for ISO text and `toLocaleString()` for people:

```js
moment('2026-03-10T09:05').format('YYYY-MM-DD HH:mm'); // 2026-03-10 09:05
const time = Temporal.PlainDateTime.from('2026-03-10T09:05');
time.toString({ smallestUnit: 'minute' }).replace('T', ' '); // 2026-03-10 09:05

moment('2026-03-10').format('MMMM D, YYYY'); // March 10, 2026
time.toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }); // March 10, 2026
```

## How do I compare or sort dates?

`<` and `>` throw an error on `Temporal` values, and `===` only tells you whether two variables hold the same object.

```js
moment('2026-01-31').isBefore('2026-03-10'); // true
const first = Temporal.PlainDate.from('2026-01-31');
const second = Temporal.PlainDate.from('2026-03-10');
Temporal.PlainDate.compare(first, second) < 0; // true
first.equals(second); // false
[second, first].sort(Temporal.PlainDate.compare).join(); // 2026-01-31,2026-03-10
```

## How do I get the difference between two dates?

```js
moment('2026-03-10').diff('2026-01-31', 'days'); // 38
Temporal.PlainDate.from('2026-01-31').until('2026-03-10').days; // 38

moment('2026-03-10').diff('2026-01-31', 'months'); // 1
Temporal.PlainDate.from('2026-01-31').until('2026-03-10', { largestUnit: 'month' }).months; // 1
```

Check month counts near the end of a month, where the two libraries can disagree:

```js
moment('2026-02-28').diff('2026-01-31', 'months'); // 1
Temporal.PlainDate.from('2026-01-31').until('2026-02-28', { largestUnit: 'month' }).months; // 0
```

## How do I replace startOf() and endOf()?

```js
moment('2026-03-10').startOf('month').format('YYYY-MM-DD'); // 2026-03-01
moment('2026-03-10').startOf('isoWeek').format('YYYY-MM-DD'); // 2026-03-09

const date = Temporal.PlainDate.from('2026-03-10');
date.with({ day: 1 }).toString(); // 2026-03-01
date.subtract({ days: date.dayOfWeek - 1 }).toString(); // 2026-03-09
```

For a week that starts on Sunday, subtract `date.dayOfWeek % 7` days. For the start of a day in a time zone, use `startOfDay()` on a `ZonedDateTime`.

There is no `endOf()`. Instead of "up to 23:59:59.999", test for "before the start of the next day".

## How do I change time zones without Moment Timezone?

Time zones are built in, so you no longer load time zone data.

```js
moment.tz('2026-03-10T09:30', 'Asia/Kolkata').tz('America/New_York').format(); // 2026-03-10T00:00:00-04:00

const kolkata = Temporal.PlainDateTime.from('2026-03-10T09:30').toZonedDateTime('Asia/Kolkata');
kolkata.withTimeZone('America/New_York').toString({ timeZoneName: 'never' }); // 2026-03-10T00:00:00-04:00
```

## How do I replace fromNow()?

`Temporal` has no relative text. Choose the unit yourself and let `Intl.RelativeTimeFormat` write the words:

```js
moment('2026-03-07').from('2026-03-10'); // 3 days ago

const days = Temporal.PlainDate.from('2026-03-10').until('2026-03-07').days;
new Intl.RelativeTimeFormat('en').format(days, 'day'); // 3 days ago
```

## How do I replace moment.duration()?

A `Temporal.Duration` keeps the units you give it. Use `total()` for one number and `round()` to carry over:

```js
moment.duration(90, 'minutes').asHours(); // 1.5
moment.duration(90, 'minutes').minutes(); // 30

const length = Temporal.Duration.from({ minutes: 90 });
length.total('hours'); // 1.5
length.minutes; // 90
length.round({ largestUnit: 'hours' }).minutes; // 30
```

## How do I store dates or send them to an API?

A Moment becomes UTC text in JSON. An `Instant` does too, without the `.000`:

```js
JSON.stringify(moment.utc('2026-03-10T04:00:00Z')); // "2026-03-10T04:00:00.000Z"
JSON.stringify(Temporal.Instant.from('2026-03-10T04:00:00Z')); // "2026-03-10T04:00:00Z"
```

A `ZonedDateTime` adds its zone, such as `[Asia/Kolkata]`, which many other systems cannot read. Call `toInstant()` first if the receiver expects plain UTC text.
