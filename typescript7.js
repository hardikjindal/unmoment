// Gives the parts of the TypeScript 5 and 6 compiler API that scan.js uses, on top of the new API in TypeScript 7.
import fs from 'node:fs';
import path from 'node:path';
import * as ast from 'typescript/ast';
import { serverFS } from 'typescript/fs';
import { API, JsxEmit, ModuleKind, ModuleResolutionKind, SymbolFlags, TypeFlags } from 'typescript/sync';

const { SyntaxKind } = ast;
const sys = {
    readFile: file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined,
    fileExists: file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
};

// TypeScript 7 runs as another process, which ends with this one. It asks the current host for each file,
// so the host can change what it reads, as in createProgram of 5 and 6.
let current = sys;
const { useOS, error } = serverFS;
const api = new API({
    fs: {
        // Unchanged files are left to TypeScript, which also knows other encodings than UTF-8.
        readFile: file => {
            const text = current.readFile(file);
            return text === undefined || text === sys.readFile(file) ? useOS : text;
        },
        fileExists: file => current.fileExists(file) || useOS,
        directoryExists: useOS, getAccessibleEntries: useOS, realpath: useOS, stat: useOS, writeFile: error, removeFile: error
    }
});

// TypeScript 7 ignores baseUrl. The same lookup is written as paths: first the alias, then the folder in baseUrl.
function withoutBaseUrl({ baseUrl, ...options }) {
    if (!baseUrl) return options;
    const paths = {};
    for (const [alias, targets] of Object.entries({ '*': [], ...options.paths })) {
        paths[alias] = [...targets, path.resolve(baseUrl, alias)].map(target => target.replaceAll('\\', '/'));
    }
    return { ...options, paths };
}

function preProcessFile(text) {
    const importedFiles = [];
    const visit = node => {
        const loads = ast.isCallExpression(node) && (node.expression.kind === SyntaxKind.ImportKeyword
            || (ast.isIdentifier(node.expression) && node.expression.text === 'require'));
        const name = loads ? node.arguments[0] : node.moduleSpecifier || node.moduleReference?.expression;
        if (name && isStringLiteralLike(name)) importedFiles.push({ fileName: name.text });
        node.forEachChild(child => { visit(child); });
    };
    const parsed = api.createSourceFile('/file.tsx', text);
    visit(parsed.sourceFile);
    parsed.dispose();
    return { importedFiles };
}

const isStringLiteralLike = node => ast.isStringLiteral(node) || ast.isNoSubstitutionTemplateLiteral(node);

// Each question to the checker goes to another process, so answers are kept.
function remember(ask) {
    const answers = new WeakMap();
    const answer = key => {
        if (!answers.has(key)) answers.set(key, ask(key));
        return answers.get(key);
    };
    answer.keep = (key, value) => answers.set(key, value);
    return answer;
}

function wrapChecker(checker) {
    const raw = new WeakMap();
    const wrapSymbol = remember(symbol => {
        const wrapped = {
            name: symbol.name,
            flags: symbol.flags,
            get declarations() {
                return symbol.declarations.map(handle => handle.kind === SyntaxKind.BindingElement ? handle.resolve()
                    : { kind: handle.kind, getSourceFile: () => ({ fileName: handle.path }) });
            }
        };
        raw.set(wrapped, symbol);
        return wrapped;
    });
    const symbolOf = symbol => symbol && wrapSymbol(symbol);
    const wrapType = remember(type => {
        let symbol;
        const wrapped = {
            flags: type.flags,
            value: type.value,
            get symbol() { return symbol ??= symbolOf(type.getSymbol()); },
            get types() { return type.getTypes().map(wrapType); },
            isUnion: () => type.isUnionType(),
            isNumberLiteral: () => type.isNumberLiteralType(),
            isClassOrInterface: () => type.isClassOrInterface()
        };
        raw.set(wrapped, type);
        return wrapped;
    });
    const getTypeAtLocation = remember(node => wrapType(checker.getTypeAtLocation(node)));
    const getSymbolAtLocation = remember(node => symbolOf(checker.getSymbolAtLocation(node)));
    return {
        // Asks about all names and calls of a file in one message, because a message for each is slow.
        prepare(source) {
            const names = [];
            const values = [];
            const collect = node => {
                if (ast.isIdentifier(node)) names.push(node);
                if (ast.isIdentifier(node) || ast.isCallExpression(node) || ast.isPropertyAccessExpression(node)) values.push(node);
                forEachChild(node, collect);
            };
            forEachChild(source, collect);
            checker.getTypeAtLocation(values).forEach((type, index) => getTypeAtLocation.keep(values[index], wrapType(type)));
            checker.getSymbolAtLocation(names).forEach((symbol, index) => getSymbolAtLocation.keep(names[index], symbolOf(symbol)));
        },
        getTypeAtLocation,
        getTypeFromTypeNode: node => wrapType(checker.getTypeFromTypeNode(node)),
        getTypeOfSymbol: remember(symbol => wrapType(checker.getTypeOfSymbol(raw.get(symbol)))),
        getSymbolAtLocation,
        getAliasedSymbol: remember(symbol => symbolOf(checker.getAliasedSymbol(raw.get(symbol)))),
        getExportSpecifierLocalTargetSymbol: node => symbolOf(checker.getExportSpecifierLocalTargetSymbol(node)),
        getShorthandAssignmentValueSymbol: node => symbolOf(checker.getShorthandAssignmentValueSymbol(node)),
        isArrayType: type => checker.isArrayType(raw.get(type)),
        isTupleType: type => checker.isTupleType(raw.get(type))
    };
}

// TypeScript 7 puts types from JSDoc comments in the tree. 5 and 6 do not, so they are left out.
const isFromComment = node => Boolean(node.flags & (ast.NodeFlags.Reparsed | ast.NodeFlags.JSDoc));

function forEachChild(node, visit) {
    node.forEachChild(child => {
        if (!isFromComment(child)) visit(child);
    });
}

let resolver;

export default {
    ...ast, JsxEmit, ModuleKind, ModuleResolutionKind, SymbolFlags, TypeFlags, sys, isStringLiteralLike, preProcessFile,
    readConfigFile: file => api.readConfigFile(file),
    parseJsonConfigFileContent: (config, host, folder, existing, file) => api.parseJsonConfigFileContent(config, { configFileName: file }),
    resolveProjectReferencePath: ({ path: target }) => target.endsWith('.json') ? target : path.join(target, 'tsconfig.json'),
    createCompilerHost(options) {
        api.clearSourceFileCache();
        resolver?.dispose();
        resolver = api.createModuleResolver(withoutBaseUrl(options));
        return current = { ...sys };
    },
    resolveModuleName: (name, file) => resolver.resolveModuleName(name, path.dirname(file)),
    createProgram(files, options) {
        const program = api.createProgram(files, withoutBaseUrl(options));
        const checker = wrapChecker(program.getProject().checker);
        return {
            getTypeChecker: () => checker,
            getSourceFile(file) {
                const source = program.getSourceFile(file);
                if (source) checker.prepare(source);
                return source;
            }
        };
    },
    forEachChild,
    skipParentheses(node) {
        // In /** @type {moment} */ (day), the comment adds a cast around day.
        while (ast.isParenthesizedExpression(node) || ((ast.isAsExpression(node) || ast.isSatisfiesExpression(node)) && isFromComment(node.type))) node = node.expression;
        return node;
    }
};
