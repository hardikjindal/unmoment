// What each Moment use becomes in Temporal, and how hard the change is.
//   easy:   there is a direct equivalent
//   review: there is an equivalent, but a person must check or decide something
//   hard:   Temporal has no equivalent, or the code cannot be understood statically
// Each rule returns [level, advice]. `use` describes the call; see describe() in scan.js.

const easy = advice => ['easy', advice];
const review = advice => ['review', advice];
const hard = advice => ['hard', advice];

const UNITS = {
    y: 'years', year: 'years', M: 'months', month: 'months', w: 'weeks', week: 'weeks', d: 'days', day: 'days',
    h: 'hours', hour: 'hours', m: 'minutes', minute: 'minutes', s: 'seconds', second: 'seconds',
    ms: 'milliseconds', millisecond: 'milliseconds'
};
export const unitName = text => UNITS[text] || UNITS[text.replace(/s$/, '')];

const getter = (whenRead, setter) => use => use.args.length
    ? review(`.with({ ${setter || whenRead}: n }). Moment rolls out-of-range values over. Temporal limits them, or throws for a month or day below 1`)
    : easy(`.${whenRead}`);

const create = zone => use => {
    const [value, second] = use.args;
    if (!value) return easy(`Temporal.Now.zonedDateTimeISO(${zone})`);
    if (second) return hard('Temporal cannot parse custom formats. Parse the text yourself, then use .from({ year, month, day })');
    if (value.type === 'Moment') return easy(zone ? `.withTimeZone(${zone})` : 'Not needed: Temporal objects never change');
    if (value.type === 'Date') return easy(`date.toTemporalInstant().toZonedDateTimeISO(${zone || 'Temporal.Now.timeZoneId()'})`);
    if (value.type === 'number') return easy(`Temporal.Instant.fromEpochMilliseconds(Math.trunc(n)).toZonedDateTimeISO(${zone || 'Temporal.Now.timeZoneId()'})`);
    if (value.type === 'string') return review('Choose by what the text holds: Temporal.PlainDate, PlainDateTime or Instant, then .from(text)');
    if (value.type === 'array') {
        return review(`new Temporal.PlainDateTime(year, month + 1, day).toZonedDateTime(${zone || 'Temporal.Now.timeZoneId()'}). Moment months run 0 to 11. Moment fills in a missing month or day, Temporal throws`);
    }
    if (value.keys) {
        return review(`Temporal.PlainDateTime.from({ year, month: month + 1, day }).toZonedDateTime(${zone || 'Temporal.Now.timeZoneId()'}). Moment months run 0 to 11. Temporal needs singular names, and all of year, month and day. Add { overflow: 'reject' }, or 31 February becomes 28`);
    }
    return review('The input type is unknown. Pick the Temporal type that matches the value');
};

const arithmetic = method => use => {
    const [amount, unit] = use.args;
    if (amount?.whole === false) return review('Temporal accepts only whole numbers. Use a smaller unit');
    if (amount?.keys) {
        // Several keys can mix signs, which Temporal rejects, or days with hours, which can differ near a clock change.
        const name = amount.keys.length === 1 && unitName(amount.keys[0]);
        if (name && amount.numeric) return easy(`.${method}({ ${name}: n })`);
        return review(`.${method}({ days: n, hours: n }) with plural names. Check signs, whole numbers and clock changes`);
    }
    if (amount?.type === 'number' && unit?.text) {
        const name = unitName(unit.text);
        return name
            ? easy(`.${method}({ ${name}: n })`)
            : review(`Temporal has no "${unit.text}" unit. Convert it, for example one quarter to 3 months`);
    }
    if (amount?.type === 'number' && !unit) return easy(`.${method}({ milliseconds: n })`);
    if (amount?.type === 'Duration') return review(`.${method}(duration). Temporal throws if the duration mixes signs`);
    return review(`.${method}({ days: n }). Check the amount and unit: Temporal accepts only whole numbers`);
};

const compare = operator => use => {
    const [other, unit] = use.args;
    const convert = other?.type === 'Moment' ? '' : 'Convert the other value to b, then ';
    let code = `Temporal.ZonedDateTime.compare(a, b) ${operator} 0`;
    if (unit) {
        // Moment compares the start of the unit, in the time zone of the first value.
        const [level, start] = startOf({ args: [unit] });
        if (level !== 'easy') {
            return review('Compare the start of the unit of both values, in the same time zone. For a day: .startOfDay(). Do not use .round() alone, which can round up');
        }
        code = start === '.startOfDay()'
            ? `Temporal.PlainDate.compare(a, b.withTimeZone(a.timeZoneId)) ${operator} 0`
            : `${code}, after ${start} on both a and b.withTimeZone(a.timeZoneId)`;
    }
    return convert ? review(convert + code) : easy(code);
};

const MILLISECONDS = { milliseconds: 1, seconds: '1e3', minutes: '6e4', hours: '36e5' };
const diff = use => {
    const [other, unit, exact] = use.args;
    // Without a unit, Moment counts milliseconds.
    const name = unit ? unitName(unit.text || '') || PARTS[unit.text] : 'milliseconds';
    // Moment compares local times for days and longer, so a day with a clock change still counts as one.
    const local = options => `a.toPlainDateTime().since(b.withTimeZone(a.timeZoneId).toPlainDateTime()${options})`;
    const months = `${local(", { largestUnit: 'months' }")}.months`;
    const differs = 'Can differ by one near the end of a month';
    if (name === 'years') return review(`${local(", { largestUnit: 'years' }")}.years. ${differs}`);
    if (name === 'months') return review(`${months}. ${differs}`);
    if (name === 'quarter') return review(`Math.trunc(${months} / 3). ${differs}`);

    const size = MILLISECONDS[name];
    const fraction = size ? 'leave out Math.trunc' : "use .total('days') in place of .days, without Math.trunc";
    const code = size === 1 ? 'a.epochMilliseconds - b.epochMilliseconds'
        : size ? `Math.trunc((a.epochMilliseconds - b.epochMilliseconds) / ${size})`
            : name === 'days' ? `${local('')}.days`
                : name === 'weeks' && `Math.trunc(${local('')}.days / 7)`;
    if (!code) return review('a.since(b.withTimeZone(a.timeZoneId), { largestUnit }), then read the unit, or .total(). Check rounding and month lengths');
    if (other?.type !== 'Moment') return review(`Convert the other value to b, then ${code}`);
    return exact && size !== 1 ? review(`${code}. If the third argument is true, ${fraction}`) : easy(code);
};

const startOf = use => {
    const unit = use.args[0]?.text;
    const name = unit && unitName(unit);
    if (unit === 'date' || name === 'days') return easy('.startOfDay()');
    if (name === 'months') return easy('.with({ day: 1 }).startOfDay()');
    if (name === 'years') return easy('.with({ month: 1, day: 1 }).startOfDay()');
    if (['hours', 'minutes', 'seconds'].includes(name)) {
        return easy(`.round({ smallestUnit: '${name.slice(0, -1)}', roundingMode: 'floor' })`);
    }
    if (/^(isoWeeks?|W)$/.test(unit)) return easy('.subtract({ days: z.dayOfWeek - 1 }).startOfDay()');
    if (/^(quarters?|Q)$/.test(unit)) return easy('.with({ month: z.month - (z.month - 1) % 3, day: 1 }).startOfDay()');
    if (name === 'weeks') {
        return review('Moment starts the week by locale. From Sunday: .subtract({ days: z.dayOfWeek % 7 }).startOfDay(). From Monday: .subtract({ days: z.dayOfWeek - 1 }).startOfDay()');
    }
    return review('The unit is not a fixed name that unmoment knows. Check which one it can be');
};

const LOCALE_FORMATS = new Map([
    ['D MMM YYYY', "{ day: 'numeric', month: 'short', year: 'numeric' }"],
    ['MMMM YYYY', "{ month: 'long', year: 'numeric' }"],
    ['MMM D', "{ month: 'short', day: 'numeric' }"],
    ['MMM', "{ month: 'short' }"],
    ['MMMM', "{ month: 'long' }"],
    ['ddd', "{ weekday: 'short' }"],
    ['dddd', "{ weekday: 'long' }"]
]);

const format = use => {
    const [pattern] = use.args;
    if (!pattern) return review(".toString({ smallestUnit: 'second', timeZoneName: 'never' }). Moment ends UTC text with Z, Temporal with +00:00");
    if (pattern.text === undefined) return hard('The format is not a fixed string, so the output cannot be predicted');
    if (pattern.text === 'YYYY-MM-DD') return easy('.toPlainDate().toString()');
    if (pattern.text === 'YYYY-MM-DD HH:mm:ss') {
        return easy(".toPlainDateTime().toString({ smallestUnit: 'second' }).replace('T', ' ')");
    }
    if (pattern.text === 'YYYY-MM-DD HH:mm') {
        return easy(".toPlainDateTime().toString({ smallestUnit: 'minute' }).replace('T', ' ')");
    }
    if (pattern.text === 'HH:mm') return easy(".toPlainTime().toString({ smallestUnit: 'minute' })");
    if (pattern.text === 'HH:mm:ss') return easy(".toPlainTime().toString({ smallestUnit: 'second' })");
    const options = LOCALE_FORMATS.get(pattern.text);
    if (options) return review(`.toLocaleString(locale, ${options}). Check order, punctuation and names in your locale`);
    return review('.toLocaleString(locale, options), or build the text from fields. Temporal has no format tokens');
};

const changeDuration = method => use => {
    const [amount, unit] = use.args;
    // Without a unit, Moment reads a number as milliseconds.
    const name = unit ? unitName(unit.text || '') : amount?.type === 'number' && 'milliseconds';
    if (['weeks', 'months', 'years'].includes(name)) {
        return review(`Temporal.Duration cannot ${method} ${name}. Apply them to a date instead`);
    }
    const value = amount?.type === 'Duration' ? 'other' : `{ ${name || 'hours'}: n }`;
    return review(`.${method}(${value}). Assign the result: Moment changes the duration itself. Fails if either has weeks, months or years`);
};

// duration.as('hours') has the same advice as duration.asHours(), and get('hours') as hours().
const sameAs = (ruleName, fallback) => use => {
    const name = unitName(use.args[0]?.text || '');
    return name ? singular[ruleName(name)](use) : review(fallback);
};
// date.get('month') has the same advice as date.month(), and set('month', n) as month(n).
const PARTS = { D: 'date', date: 'date', dates: 'date', Q: 'quarter', quarter: 'quarter', quarters: 'quarter', W: 'isoWeek', isoWeek: 'isoWeek',
    isoWeeks: 'isoWeek', isoWeekday: 'isoWeekday', weekday: 'weekday', dayOfYear: 'dayOfYear' };
const samePart = fallback => use => {
    const [unit, ...args] = use.args;
    const name = unit?.text && (unitName(unit.text) || PARTS[unit.text]);
    return name ? singular[name]({ args }) : review(fallback);
};
// month('June') and day('Monday') take names.
const setByNumber = (use, advice) => review(use.args[0].type === 'string'
    ? `${advice}. Temporal does not read names, so turn text such as "June" or "Monday" into Moment's number first` : advice);

const capital = text => text[0].toUpperCase() + text.slice(1);

const names = 'Use Intl.DateTimeFormat for month, weekday and locale data';
const relative = 'Use Intl.RelativeTimeFormat and choose the unit yourself. Wording will differ';
const iso = easy(".toInstant().toString({ fractionalSecondDigits: 3 })");

const invalid = 'Temporal throws on bad input instead of making an invalid value. ';
const noLocale = 'Temporal objects have no locale. Pass it to .toLocaleString()';
const noGlobalLocale = 'Temporal has no global locale. Pass a locale to each .toLocaleString()';

// The languages whose format() output has its own digits in Moment 2.31, without the regions that use 0 to 9.
const LOCAL_DIGITS = /^(ar|bn|bo|fa|gu|hi|km|kn|ku|mr|my|ne|pa|ps|ta)(?![a-z]|[-_](dz|kw|ly|ma|tn|kmr))/i;
const setLocale = advice => use => {
    const [name] = use.args;
    // locale() without a name only reads it.
    if (!name || (name.text !== undefined && !LOCAL_DIGITS.test(name.text))) return hard(advice);
    return hard(`${advice}. In ar, fa, hi and some other locales, every Moment format() writes local digits, even for YYYY-MM-DD. Temporal's .toString() writes 0 to 9`);
};

// The values of moment.HTML5_FMT are format strings. Each gets the Temporal code that writes the same text.
const HTML5_FORMATS = {
    DATETIME_LOCAL: ".toPlainDateTime().toString({ smallestUnit: 'minute' })",
    DATETIME_LOCAL_SECONDS: ".toPlainDateTime().toString({ smallestUnit: 'second' })",
    DATETIME_LOCAL_MS: ".toPlainDateTime().toString({ smallestUnit: 'millisecond' })",
    DATE: '.toPlainDate().toString()',
    TIME: ".toPlainTime().toString({ smallestUnit: 'minute' })",
    TIME_SECONDS: ".toPlainTime().toString({ smallestUnit: 'second' })",
    TIME_MS: ".toPlainTime().toString({ smallestUnit: 'millisecond' })",
    WEEK: '.yearOfWeek and .weekOfYear, joined as YYYY-Www',
    MONTH: '.toPlainDate().toPlainYearMonth().toString()'
};

const singular = {
    'moment()': create(''),
    'moment.utc': create("'UTC'"),
    'moment.tz': use => use.args.length > 2
        ? hard('Temporal cannot parse custom formats. Parse the text yourself, then use .from()')
        : use.args.length === 1
            ? easy('Temporal.Now.zonedDateTimeISO(zone)')
            : ['Moment', 'Date', 'number', 'array'].includes(use.args[0]?.type) || use.args[0]?.keys
                ? create('zone')({ args: [use.args[0]] })
                : review('Temporal.PlainDateTime.from(text).toZonedDateTime(zone), or Instant for text with an offset'),
    'moment.tz.guess': () => easy('Temporal.Now.timeZoneId()'),
    'moment.tz.setDefault': () => hard('Temporal has no global default time zone. Pass the zone each time'),
    'moment.unix': () => easy('Temporal.Instant.fromEpochMilliseconds(Math.trunc(n * 1000)).toZonedDateTimeISO(zone)'),
    'moment.now': () => easy('Date.now()'),
    'moment.isMoment': () => review('value instanceof Temporal.ZonedDateTime'),
    'moment.isDate': () => easy('value instanceof Date'),
    'moment.isDuration': () => review('value instanceof Temporal.Duration'),
    'moment.duration': use => {
        const [amount, unit] = use.args;
        if (amount?.type === 'string' && !unit) return review('Temporal.Duration.from(text) reads ISO text such as "PT1H30M", but not "1:30"');
        // Without a unit, Moment reads a number as milliseconds.
        const name = amount?.type === 'number' && (unit ? unitName(unit.text || '') : 'milliseconds');
        return review(`Temporal.Duration.from({ ${name || 'hours'}: n }). Whole numbers only`);
    },
    'moment.parseZone': () => review('Temporal.ZonedDateTime with a fixed-offset time zone'),
    'moment.min': () => review('Sort with Temporal.ZonedDateTime.compare and take the first'),
    'moment.max': () => review('Sort with Temporal.ZonedDateTime.compare and take the last'),
    'moment.locale': setLocale(noGlobalLocale),
    'moment.lang': setLocale(noGlobalLocale),
    'moment/locale': use => setLocale(`Loading this file also sets Moment's locale everywhere. ${noGlobalLocale}`)({
        args: [{ text: use.args[0].text?.split('/').pop() }]
    }),
    'moment.locales': () => hard('Temporal has no list of locales. Intl.DateTimeFormat.supportedLocalesOf(tags) checks the ones you name'),
    'moment.localeData': () => hard(names),
    'moment.updateLocale': () => hard(names),
    'moment.defineLocale': () => hard(names),
    'moment.months': () => hard(names),
    'moment.monthsShort': () => hard(names),
    'moment.weekdays': () => hard(names),
    'moment.weekdaysShort': () => hard(names),
    'moment.weekdaysMin': () => hard(names),
    'moment.normalizeUnits': () => review('Temporal unit names are fixed, such as "hour" or "hours". Replace short forms such as "h" yourself'),
    'moment.parseTwoDigitYear': () => review('Temporal does not read two-digit years. Moment reads 69 to 99 as 1900s and the rest as 2000s, unless this is replaced'),
    'moment.relativeTimeThreshold': () => hard(relative),
    'moment.relativeTimeRounding': () => hard(relative),
    'moment.calendarFormat': () => hard(relative),
    'moment.version': () => review('Only describes Moment. Remove it together with Moment'),
    'moment.suppressDeprecationWarnings': () => review('Only affects Moment. Remove it together with Moment'),
    'moment.deprecationHandler': () => review('Only affects Moment. Remove it together with Moment'),
    'moment.ISO_8601': () => hard('Used for parsing with a format. Temporal parses ISO text without it'),
    'moment.RFC_2822': () => hard('Used for parsing RFC 2822 text, which Temporal cannot read. Parse it yourself, or use new Date(text) after checking the input'),
    'moment.defaultFormat': () => hard('Temporal has no global default format. Write the format out where the text is made'),
    'moment.invalid': () => hard(`${invalid}Use null or undefined to mean there is no value`),
    'moment.HTML5_FMT': () => review('Temporal has no format strings. Replace each format call with the matching .toString()'),
    ...Object.fromEntries(Object.entries(HTML5_FORMATS).map(([name, code]) => [
        `moment.HTML5_FMT.${name}`, () => review(`Replace the format call with ${code}`)
    ])),

    clone: () => easy('Not needed: Temporal objects never change'),
    toDate: () => easy('new Date(z.epochMilliseconds)'),
    valueOf: () => easy('.epochMilliseconds'),
    unix: () => easy('Math.floor(z.epochMilliseconds / 1000)'),
    toISOString: use => use.args.length ? review(".toString({ fractionalSecondDigits: 3, timeZoneName: 'never' }) if the argument is true") : iso,
    toJSON: () => iso,
    format,
    add: arithmetic('add'),
    subtract: arithmetic('subtract'),
    startOf,
    endOf: () => review('Usually better as "before the start of the next unit". Temporal has no endOf'),
    diff,
    isSame: compare('==='),
    isBefore: compare('<'),
    isAfter: compare('>'),
    isSameOrBefore: compare('<='),
    isSameOrAfter: compare('>='),
    isBetween: () => review('Two Temporal.ZonedDateTime.compare calls. Check whether the ends are included'),
    isValid: () => hard(`${invalid}Move the check to where the value is created`),
    invalidAt: () => hard(`${invalid}Check each field yourself if you need to know which one was wrong`),
    parsingFlags: () => hard(`${invalid}Check the text yourself if you need the reason`),
    creationData: () => hard('Temporal does not keep the original input. Store it yourself if you need it'),
    // Moment's deprecated instance methods are named the wrong way round.
    min: () => review('Returns the LATER of the two, despite its name. Temporal.ZonedDateTime.compare(a, b) >= 0 ? a : b'),
    max: () => review('Returns the EARLIER of the two, despite its name. Temporal.ZonedDateTime.compare(a, b) <= 0 ? a : b'),
    parseZone: () => review('Take the offset from the original text: Temporal.Instant.from(text).toZonedDateTimeISO(offset). Moment uses UTC if the text has none'),
    isDSTShifted: () => review('Compare .toPlainDateTime() with the local time you asked for. They differ if the clocks skipped it'),
    inspect: () => review('.toString(). Moment returns text such as moment("2026-01-01T00:00:00.000"), meant for debugging'),
    year: getter('year'),
    month: use => use.args.length
        ? setByNumber(use, '.with({ month: n + 1 }). Temporal months run 1 to 12, Moment months 0 to 11')
        : review('.month - 1. Temporal months run 1 to 12, Moment months 0 to 11'),
    date: getter('day'),
    hour: getter('hour'),
    minute: getter('minute'),
    second: getter('second'),
    millisecond: getter('millisecond'),
    dayOfYear: use => use.args.length ? review('.with({ month: 1, day: 1 }).add({ days: n - 1 })') : easy('.dayOfYear'),
    day: use => use.args.length
        ? setByNumber(use, '.add({ days: n - z.dayOfWeek % 7 })')
        : easy('.dayOfWeek % 7'),
    isoWeekday: use => use.args.length ? setByNumber(use, '.add({ days: n - z.dayOfWeek })') : easy('.dayOfWeek'),
    isoWeek: use => use.args.length ? review('.add({ weeks: n - z.weekOfYear })') : easy('.weekOfYear'),
    week: use => use.args.length
        ? review('.add({ weeks: n - week }), where week is the current week number in your locale. .weekOfYear is always the ISO week')
        : review('.weekOfYear is always the ISO week. Moment uses the locale week'),
    weekday: use => use.args.length
        ? review('Depends on the locale. Week from Sunday: .add({ days: n - z.dayOfWeek % 7 }). From Monday: .add({ days: n + 1 - z.dayOfWeek })')
        : review('Depends on the locale. .dayOfWeek is always 1 for Monday to 7 for Sunday'),
    quarter: use => use.args.length
        ? review('.with({ month: (n - 1) * 3 + (z.month - 1) % 3 + 1 })')
        : review('Math.ceil(z.month / 3)'),
    set: samePart('.with({ ... }). Months run 1 to 12, date is called day, and out-of-range values are limited, not rolled over'),
    get: samePart('Read the matching property, such as .year. Months run 1 to 12, date is .day, and day is .dayOfWeek % 7'),
    daysInMonth: () => easy('.daysInMonth'),
    isLeapYear: () => easy('.inLeapYear'),
    tz: use => use.args.length === 0
        ? review('.timeZoneId. Moment gives undefined unless a zone was set with .tz(), Temporal always has one')
        : use.args.length === 1 ? easy('.withTimeZone(zone)') : review('.toPlainDateTime().toZonedDateTime(zone)'),
    utc: use => use.args.length ? review('.toPlainDateTime().toZonedDateTime("UTC")') : easy(".withTimeZone('UTC')"),
    local: use => use.args.length
        ? review('.toPlainDateTime().toZonedDateTime(Temporal.Now.timeZoneId())')
        : easy('.withTimeZone(Temporal.Now.timeZoneId())'),
    utcOffset: use => use.args.length
        ? review(use.args.length > 1 ? '.toPlainDateTime().toZonedDateTime("+05:30") if the second argument is true'
            : '.withTimeZone("+05:30") style fixed offset')
        : easy('.offsetNanoseconds / 6e10'),
    isDST: () => review('Compare .offsetNanoseconds with a January and a July date'),
    toObject: () => review('Read the fields you need. Months run 1 to 12'),
    toArray: () => review('Read the fields you need. Months run 1 to 12'),
    toString: () => review('Output text differs. Check who reads it'),
    fromNow: () => hard(relative),
    toNow: () => hard(relative),
    from: () => hard(relative),
    to: () => hard(relative),
    calendar: () => hard(relative),
    locale: setLocale(noLocale),
    lang: setLocale(noLocale),
    localeData: () => hard(names),

    ...Object.fromEntries(['hours', 'minutes', 'seconds', 'milliseconds'].flatMap(unit => [
        [`duration.as${capital(unit)}`, () => review(`.total({ unit: '${unit}' }). Add relativeTo if it holds weeks, months or years`)],
        [`duration.${unit}`, () => review(`.round({ largestUnit: 'days' }).${unit}. Moment carries over by itself, Temporal does not`)]
    ])),
    ...Object.fromEntries(['Days', 'Weeks', 'Months', 'Years'].map(unit => [
        `duration.as${unit}`, () => review(`.total({ unit: '${unit.toLowerCase()}', relativeTo: date }). Moment uses average lengths, Temporal counts real days`)
    ])),
    'duration.asQuarters': () => review(".total({ unit: 'months', relativeTo: date }) / 3. Moment uses average lengths, Temporal counts real days"),
    'duration.days': () => review(".round({ largestUnit: 'days' }).days. Moment moves long day counts into months, so 40 days gives 9; Temporal gives 40"),
    'duration.weeks': () => review('Math.trunc(days / 7), with days as advised for .days(). Temporal keeps weeks and days apart'),
    'duration.months': () => review(".round({ largestUnit: 'years', relativeTo: date }).months. Moment uses average lengths, Temporal counts real days"),
    'duration.years': () => review(".round({ largestUnit: 'years', relativeTo: date }).years. Moment uses average lengths, Temporal counts real days"),
    'duration.as': sameAs(name => `duration.as${capital(name)}`, '.total({ unit }). Add relativeTo if it holds weeks, months or years'),
    'duration.get': sameAs(name => `duration.${name}`, 'Read the matching field, such as .hours. Moment carries over by itself, Temporal does not'),
    'duration.add': changeDuration('add'),
    'duration.subtract': changeDuration('subtract'),
    'duration.abs': () => review('.abs(). Assign the result: Moment changes the duration itself'),
    'duration.valueOf': () => review(".total({ unit: 'milliseconds' }). Add relativeTo if it holds weeks, months or years"),
    'duration.isValid': () => hard(`${invalid}Move the check to where the value is created`),
    'duration.locale': () => hard('Temporal.Duration has no locale. Pass it to .toLocaleString()'),
    'duration.localeData': () => hard(names),
    'duration.humanize': () => hard(relative),
    'duration.clone': () => easy('Not needed: Temporal objects never change'),
    ...Object.fromEntries(['toISOString', 'toJSON', 'toString'].map(name => [
        `duration.${name}`, () => review('.toString(). Units may be balanced differently')
    ])),

    coercion: () => review('Temporal objects throw in <, >, -, +, Number() and Math.max(). Use .epochMilliseconds or .compare()'),
    'as text': () => review('Temporal writes ISO text here. Check who reads it'),
    'new Date()': use => use.args[0].type === 'Moment'
        ? easy('new Date(z.epochMilliseconds). Without .epochMilliseconds it throws')
        : review('The value is only sometimes a Moment. new Date() throws for a Temporal value, so use new Date(z.epochMilliseconds) for those'),
    computed: () => hard('The method name is worked out at run time'),
    'Moment type': () => review('Temporal.ZonedDateTime, or PlainDate if only the day matters'),
    'Duration type': () => review('Temporal.Duration')
};

// Moment accepts plural names: hours() is hour(), dates() is date().
for (const name of ['year', 'month', 'date', 'hour', 'minute', 'second', 'millisecond', 'day', 'week', 'isoWeek', 'quarter']) {
    singular[name + 's'] = singular[name];
}

// These are not calls, or are often replaced by assignment, so their rules apply as they are.
const NOT_CALLS = new Set(['moment.ISO_8601', 'moment.version', 'moment.suppressDeprecationWarnings', 'moment.deprecationHandler',
    'moment.parseTwoDigitYear', 'moment.calendarFormat', 'moment.RFC_2822', 'moment.defaultFormat', 'moment.HTML5_FMT',
    ...Object.keys(HTML5_FORMATS).map(name => `moment.HTML5_FMT.${name}`), 'coercion', 'as text', 'computed', 'Moment type', 'Duration type']);

const changesReceiver = new Set(['add', 'subtract', 'startOf', 'endOf', 'set', 'utc', 'local', 'utcOffset', 'tz', 'locale',
    'year', 'month', 'date', 'hour', 'minute', 'second', 'millisecond', 'day', 'week', 'isoWeek', 'quarter',
    'dayOfYear', 'isoWeekday', 'weekday', 'parseZone']);
const changesWithoutArguments = new Set(['utc', 'local', 'parseZone']);

const passed = review('Passed or read without being called. Check what the receiving code does with it');

export function judge(use) {
    const rule = Object.hasOwn(singular, use.name) && singular[use.name];
    if (use.name === 'moment') return passed;
    if (!rule) {
        return use.name.startsWith('duration.')
            ? review('Temporal.Duration has fields such as .hours, and .total({ unit }) for asHours()')
            : hard('No rule yet. This may come from a Moment plugin');
    }
    if (!use.called && !NOT_CALLS.has(use.name)) return passed;
    const [level, advice] = rule(use);
    const base = changesReceiver.has(use.name) ? use.name : use.name.replace(/s$/, '');
    const mutates = changesReceiver.has(base) && (use.args.length > 0 || changesWithoutArguments.has(base));
    if (use.shared && mutates && level !== 'hard') {
        return review(`${advice}. This changes an existing Moment; Temporal returns a new value, so assign the result`);
    }
    return [level, advice];
}
