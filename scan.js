import fs from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';
import { judge } from './rules.js';

// TypeScript 7 has a new compiler API, so there an adapter gives the old one.
const ts = typescript.createProgram ? typescript : (await import('./typescript7.js')).default;

const SKIP = new Set(['node_modules', 'bower_components', 'dist', 'build', 'coverage', 'vendor']);
const SOURCE = /\.[cm]?[jt]sx?$/;
const COMPONENT = /\.(vue|svelte|astro)$/;
const IGNORED = /\.d\.[cm]?ts$|\.min\.js$/;
const COERCING = new Set([
    ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
    ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken
]);
// Loading one of these files also sets Moment's global locale. The name can be worked out at run time.
const LOCALE_FILE = /^['"`]moment\/(dist\/)?locale\//;
const TO_NUMBER = new Set(['Number', 'Math.max', 'Math.min']);
// Names that on their own suggest a date library, used when a value has no known type.
const TELLING = new Set(['startOf', 'endOf', 'isSame', 'isBefore', 'isAfter', 'isSameOrBefore', 'isSameOrAfter',
    'fromNow', 'toNow', 'utcOffset', 'daysInMonth', 'isoWeek', 'isoWeekday']);

function findFiles(folder, found = { sources: [], components: [] }) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) {
            if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) findFiles(full, found);
        } else if (SOURCE.test(entry.name) && !IGNORED.test(entry.name)) {
            found.sources.push(full);
        } else if (COMPONENT.test(entry.name)) {
            found.components.push(full);
        }
    }
    return found;
}

// Reads tsconfig.json, the configs it references and jsconfig.json. Only tsconfig.json gives all its options.
// The others give their import aliases, because projects often keep those there.
function readConfigs(root) {
    const main = path.join(root, 'tsconfig.json');
    const configs = new Set([main]);
    const parsed = [];
    const read = file => {
        if (!fs.existsSync(file)) return;
        // Files are found by findFiles, so the config does not need to list them.
        const host = { ...ts.sys, readDirectory: () => [] };
        const config = ts.readConfigFile(file, ts.sys.readFile).config || {};
        const { options, projectReferences = [] } = ts.parseJsonConfigFileContent(config, host, path.dirname(file), undefined, file);
        parsed.push(options);
        for (const reference of projectReferences) configs.add(path.normalize(ts.resolveProjectReferencePath(reference)));
    };
    // The set grows while it is read, so references of references are followed, each once.
    for (const file of configs) read(file);
    read(path.join(root, 'jsconfig.json'));

    const paths = {};
    for (const options of parsed) {
        const base = options.baseUrl || options.pathsBasePath;
        for (const [alias, targets] of Object.entries(options.paths || {})) {
            paths[alias] = [...new Set([...(paths[alias] || []), ...targets.map(target => path.resolve(base, target))])];
        }
    }
    const own = fs.existsSync(main) ? parsed[0] : {};
    return { ...own, baseUrl: parsed.find(options => options.baseUrl)?.baseUrl, paths };
}

function compilerOptions(root) {
    return {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.Preserve,
        target: ts.ScriptTarget.ESNext,
        ...readConfigs(root),
        allowJs: true, checkJs: false, noEmit: true, skipLibCheck: true, strictNullChecks: true,
        esModuleInterop: true, allowSyntheticDefaultImports: true, types: [], maxNodeModuleJsDepth: 0,
        composite: false, incremental: false
    };
}

// Comments come first, so a commented-out script is not read.
const SCRIPT = /<!--[\s\S]*?-->|(<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>)([\s\S]*?)<\/script\s*>/gi;

// Keeps only the scripts of a component. Everything else becomes spaces, so lines and columns stay the same.
function readScripts(file) {
    const text = fs.readFileSync(file, 'utf8');
    const blank = part => part.replace(/[^\r\n]/g, ' ');
    const astro = file.endsWith('.astro');
    let typed = astro;
    let result = '';
    let end = 0;
    const keep = (start, code) => {
        result += blank(text.slice(end, start)) + code;
        end = start + code.length;
    };
    const front = astro && /^(\s*---)([\s\S]*?)^---/m.exec(text);
    if (front?.index === 0) keep(front[1].length, front[2]);
    SCRIPT.lastIndex = end;
    for (let match; (match = SCRIPT.exec(text));) {
        const [, tag, attributes, code] = match;
        if (!tag || /\btype\s*=\s*["']?[^"'\s]*json/i.test(attributes)) continue;
        typed ||= /\blang\s*=\s*["']?tsx?\b/i.test(attributes);
        keep(match.index + tag.length, code);
    }
    return { name: file + (typed ? '.ts' : '.js'), text: result + blank(text.slice(end)) };
}

// Shows each component to TypeScript as a script next to it: App.vue becomes App.vue.ts, which './App.vue' resolves to.
function addComponents(host, components) {
    const scripts = new Map();
    for (const file of components) {
        const { name, text } = readScripts(file);
        scripts.set(name, text);
    }
    const { readFile, fileExists } = host;
    host.readFile = file => scripts.get(path.normalize(file)) ?? readFile(file);
    host.fileExists = file => scripts.has(path.normalize(file)) || fileExists(file);
    return [...scripts.keys()];
}

// People write @param {moment} for a date, but Moment's types have no type of that name, so TypeScript takes the
// moment function instead. This adds the type to what TypeScript reads. The file on disk stays as it is.
function addMomentType(host) {
    const { readFile } = host;
    host.readFile = file => {
        const text = readFile(file);
        return /[\\/]moment[\\/].*\.d\.ts$/.test(file) && /^export = moment;/m.test(text)
            ? `${text}\ninterface moment extends moment.Moment {}\n` : text;
    };
}

function momentResolves(file, options, host) {
    const text = host.readFile(file);
    if (!text.includes('moment')) return true;
    return ts.preProcessFile(text, true, true).importedFiles
        .filter(({ fileName }) => fileName === 'moment' || fileName === 'moment-timezone')
        .every(({ fileName }) => ts.resolveModuleName(fileName, file, options, host).resolvedModule);
}

// Returns { files, uses, unsure, unread }. `unread` counts component files, whose templates are not read.
// Reads files only; never changes them.
// `exclude` leaves out results whose path contains one of the texts. The files still load, so types stay correct.
export function scan(folder, { exclude = [] } = {}) {
    const root = path.resolve(folder);
    const { sources, components } = findFiles(root);
    const options = compilerOptions(root);
    const host = ts.createCompilerHost(options);
    addMomentType(host);
    const files = [...new Set([...sources, ...addComponents(host, components)])];
    const missing = files.filter(file => !momentResolves(file, options, host));
    if (missing.length) {
        throw new Error(`Moment is not installed for ${missing.length} files that import it, such as ${path.join(root, relative(missing[0]))}.\n`
            + 'Run your package install first. Without Moment\'s types the result would be wrong.');
    }

    const program = ts.createProgram(files, options, host);
    const checker = program.getTypeChecker();
    const uses = [];
    const unsure = [];

    const included = files.filter(file => !exclude.some(text => relative(file).includes(text)));
    for (const file of included) {
        const source = program.getSourceFile(file);
        if (source) visit(source, source);
    }
    return { files: included.length, uses, unsure, unread: components.length };

    function relative(file) {
        return path.relative(root, file).replaceAll('\\', '/').replace(/(\.(?:vue|svelte|astro))\.[jt]s$/, '$1');
    }

    function visit(node, source) {
        inspectLocaleFile(node, source);
        if (ts.isImportDeclaration(node)) return;
        inspect(node, source);
        ts.forEachChild(node, child => visit(child, source));
    }

    function inspect(node, source) {
        inspectConversion(node, source);
        if (passesMoment(node)) record('moment', node, undefined, source);
        if (ts.isCallExpression(node) && kindOf(node.expression) === 'static') {
            record('moment()', node, node, source);
        } else if (ts.isPropertyAccessExpression(node)) {
            const kind = kindOf(node.expression);
            if (kind === 'static') {
                // moment.Moment inside a type is reported as a type below.
                if (insideType(node)) return;
                // moment.tz.guess() is its own function, not a use of moment.tz().
                const nested = ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node;
                const last = nested ? node.parent : node;
                record('moment.' + node.name.text + (nested ? '.' + last.name.text : ''), last.name, callOf(last), source);
            } else if (kind === 'Moment') {
                record(node.name.text, node.name, callOf(node), source, !isFresh(node.expression));
            } else if (kind === 'Duration') {
                record('duration.' + node.name.text, node.name, callOf(node), source);
            } else if (kind === 'any' && TELLING.has(node.name.text) && callOf(node)) {
                unsure.push({ ...place(node.name, source), name: node.name.text });
            }
        } else if (ts.isIdentifier(node) && ownName(node)) {
            if (insideType(node)) return;
            // tz.guess() is its own function, as in moment.tz.guess().
            const nested = ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node;
            const last = nested ? node.parent : node;
            record('moment.' + ownName(node) + (nested ? '.' + last.name.text : ''), nested ? last.name : node, callOf(last), source);
        } else if (ts.isIdentifier(node) && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node)) {
            if (kindOf(node) === 'static') record('moment', node, undefined, source);
        } else if (ts.isElementAccessExpression(node)) {
            if (['static', 'Moment', 'Duration'].includes(kindOf(node.expression))) record('computed', node, undefined, source);
        } else if (ts.isBinaryExpression(node) && COERCING.has(node.operatorToken.kind)) {
            if ([node.left, node.right].some(side => ['Moment', 'Duration'].includes(kindOf(side)))) {
                record('coercion', node, undefined, source);
            }
        } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.PlusToken) {
            if (['Moment', 'Duration'].includes(kindOf(node.operand))) record('coercion', node, undefined, source);
        } else if (ts.isTypeReferenceNode(node)) {
            const name = momentName(checker.getTypeFromTypeNode(node));
            if (name === 'Moment' || name === 'Duration') record(name + ' type', node, undefined, source);
        }
    }

    // import 'moment/locale/de', require('moment/locale/de') and import(`moment/locale/${name}`).
    function inspectLocaleFile(node, source) {
        const loads = ts.isCallExpression(node)
            && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require');
        const file = ts.isImportDeclaration(node) ? node.moduleSpecifier : loads ? node.arguments[0] : undefined;
        if (file && LOCALE_FILE.test(file.getText(source))) record('moment/locale', file, { arguments: [file] }, source);
    }

    // new Date(day), Math.max(a, b) and `${day}` use a Moment without calling any of its methods.
    function inspectConversion(node, source) {
        const isDate = value => ['Moment', 'Duration'].includes(kindOf(value));
        if (ts.isTemplateSpan(node)) {
            if (isDate(node.expression)) record('as text', node.expression, undefined, source);
        } else if (ts.isNewExpression(node) && node.expression.getText(source) === 'Date' && node.arguments?.length === 1) {
            if (kindOf(node.arguments[0]) === 'Moment') record('new Date()', node, node, source);
        } else if (ts.isCallExpression(node)) {
            const name = node.expression.getText(source);
            if (name !== 'String' && !TO_NUMBER.has(name)) return;
            for (const argument of node.arguments.filter(isDate)) record(name === 'String' ? 'as text' : 'coercion', argument, undefined, source);
        }
    }

    // True where Moment itself, not a date, is exported, put in an object or assigned to a property.
    function passesMoment(node) {
        if (ts.isExportDeclaration(node)) {
            return !node.isTypeOnly && /^moment(-timezone)?$/.test(node.moduleSpecifier?.text)
                && (!node.exportClause || ts.isNamespaceExport(node.exportClause));
        }
        if (ts.isExportSpecifier(node)) {
            if (node.isTypeOnly || node.parent.parent.isTypeOnly) return false;
            return isMomentItself(checker.getExportSpecifierLocalTargetSymbol(node));
        }
        // In export default moment, TypeScript gives the type called moment, so the symbol is needed.
        if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) {
            return isMomentItself(checker.getSymbolAtLocation(node.expression));
        }
        const value = ts.isExportAssignment(node) ? node.expression
            : ts.isPropertyAssignment(node) ? node.initializer
                : ts.isShorthandPropertyAssignment(node) ? node.name
                    : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
                        && ts.isPropertyAccessExpression(node.left) ? node.right : undefined;
        return Boolean(value) && kindOf(value) === 'static';
    }

    function isMomentItself(symbol) {
        const target = symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        return Boolean(target) && momentName(checker.getTypeOfSymbol(target)) === 'static';
    }

    function record(name, at, call, source, shared = false) {
        const args = call ? call.arguments.map(describe) : [];
        const [level, advice] = judge({ name, args, shared, called: Boolean(call) });
        uses.push({ ...place(at, source), name, level, advice });
    }

    function place(node, source) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        return { file: relative(source.fileName), line: line + 1, column: character + 1 };
    }

    function describe(argument) {
        const type = checker.getTypeAtLocation(argument);
        // A value that is only sometimes a Moment needs a check: moment(undefined) is now, and moment(null) is invalid.
        const mixed = type.isUnion() && !type.types.every(momentName);
        const name = (!mixed && momentName(type))
            || (type.flags & ts.TypeFlags.NumberLike ? 'number' : type.flags & ts.TypeFlags.StringLike ? 'string'
                : type.symbol?.name === 'Date' ? 'Date' : checker.isArrayType(type) || checker.isTupleType(type) ? 'array' : 'unknown');
        const described = { type: name, text: ts.isStringLiteralLike(argument) ? argument.text : undefined };
        if (type.isNumberLiteral()) described.whole = Number.isInteger(type.value);
        if (ts.isObjectLiteralExpression(argument)) {
            const plain = argument.properties.every(property => property.name && !ts.isComputedPropertyName(property.name));
            const values = argument.properties.map(property => checker.getTypeAtLocation(property.initializer || property));
            described.keys = plain ? argument.properties.map(property => property.name.text) : [];
            described.numeric = values.every(value => value.flags & ts.TypeFlags.NumberLike
                && (!value.isNumberLiteral() || Number.isInteger(value.value)));
        }
        return described;
    }

    function kindOf(expression) {
        const type = checker.getTypeAtLocation(expression);
        if (type.flags & ts.TypeFlags.Any) return 'any';
        return momentName(type);
    }

    function fromMoment(symbol) {
        return /\/moment(-timezone)?\//.test(symbol.declarations?.[0]?.getSourceFile().fileName);
    }

    // 'Moment', 'Duration', 'static' (the moment function itself) or undefined.
    function momentName(type) {
        const parts = type.isUnion() ? type.types : [type];
        for (const part of parts) {
            const symbol = part.symbol;
            if (!symbol || !fromMoment(symbol)) continue;
            if (symbol.name === 'Moment' || symbol.name === 'Duration') return symbol.name;
            if (symbol.name === 'moment' && part.isClassOrInterface()) return 'Moment';
            if (symbol.name === 'moment' || symbol.name === 'export=') return 'static';
        }
        return undefined;
    }

    // 'utc' for a name that stands for moment.utc, from import { utc } or const { utc } = moment. Otherwise undefined.
    function ownName(node) {
        if (ts.isBindingElement(node.parent) && node.parent.initializer !== node) return undefined;
        const { parent } = node;
        const exported = ts.isExportSpecifier(parent);
        // In export { utc as time }, only utc is the use.
        if (exported && node !== (parent.propertyName || parent.name)) return undefined;
        const symbol = exported ? checker.getExportSpecifierLocalTargetSymbol(parent)
            : ts.isShorthandPropertyAssignment(parent) ? checker.getShorthandAssignmentValueSymbol(parent)
                : checker.getSymbolAtLocation(node);
        const binding = symbol?.declarations?.[0];
        const alias = symbol?.flags & ts.SymbolFlags.Alias;
        // export { utc } from 'moment' gives Moment's own symbol, not an alias.
        if (alias || (exported && symbol && fromMoment(symbol))) {
            const target = alias ? checker.getAliasedSymbol(symbol) : symbol;
            const isValue = target.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable);
            return isValue && fromMoment(target) && momentName(checker.getTypeOfSymbol(target)) !== 'static' ? target.name : undefined;
        }
        if (binding && ts.isBindingElement(binding) && !binding.dotDotDotToken && kindOf(binding.parent) === 'static') {
            return (binding.propertyName || binding.name).text;
        }
        return undefined;
    }

    // True when the value was just created, so changing it cannot affect other code.
    function isFresh(expression) {
        expression = ts.skipParentheses(expression);
        if (!ts.isCallExpression(expression)) return false;
        const callee = expression.expression;
        if (kindOf(callee) === 'static' || (ts.isIdentifier(callee) && ownName(callee))) return true;
        if (!ts.isPropertyAccessExpression(callee)) return false;
        const kind = kindOf(callee.expression);
        return kind === 'static' || (kind === 'Moment' && (callee.name.text === 'clone' || isFresh(callee.expression)));
    }
}

function callOf(node) {
    return ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;
}

function insideType(node) {
    return Boolean(ts.findAncestor(node, ancestor => ts.isTypeNode(ancestor)));
}
