#!/usr/bin/env node
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const server = new McpServer({
    name: 'ts-agent',
    description: 'TypeScript Language Service MCP Server',
    title: 'TS MCP Server',
    version: '1.0.0',
});

const rootDir = process.cwd();

// Load tsconfig.json
const configPath = ts.findConfigFile(rootDir, ts.sys.fileExists, 'tsconfig.json');
let compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
};
let projectFileNames: string[] = [];

if (configPath) {
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(
        configFile.config,
        ts.sys,
        path.dirname(configPath)
    );
    compilerOptions = parsedConfig.options;
    projectFileNames = parsedConfig.fileNames;
}

// A simple cache for file contents
const files = new Map<string, {version: number; content: string}>();

// Initialize cache with project files
for (const fileName of projectFileNames) {
    const absolutePath = path.isAbsolute(fileName) ? fileName : path.resolve(rootDir, fileName);
    if (fs.existsSync(absolutePath)) {
        files.set(absolutePath, {version: 0, content: fs.readFileSync(absolutePath, 'utf8')});
    }
}

const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => Array.from(files.keys()),
    getScriptVersion: (fileName) => files.get(fileName)?.version.toString() ?? '0',
    getScriptSnapshot: (fileName) => {
        let file = files.get(fileName);
        if (!file) {
            if (!fs.existsSync(fileName)) return undefined;
            const content = fs.readFileSync(fileName, 'utf8');
            file = {version: 0, content};
            files.set(fileName, file);
        }
        return ts.ScriptSnapshot.fromString(file.content);
    },
    getCurrentDirectory: () => rootDir,
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
};

const services = ts.createLanguageService(host, ts.createDocumentRegistry());

function updateFile(fileName: string, content?: string) {
    const absolutePath = path.isAbsolute(fileName) ? fileName : path.resolve(rootDir, fileName);
    const existing = files.get(absolutePath);
    const newContent = content ?? fs.readFileSync(absolutePath, 'utf8');
    
    if (!existing || existing.content !== newContent) {
        files.set(absolutePath, {
            version: (existing?.version ?? 0) + 1,
            content: newContent,
        });
    }
    return absolutePath;
}

server.registerTool(
    'hover',
    {
        description: 'Get hover information for a specific position in a file',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
            line: z.number().describe('Line number (0-indexed)'),
            character: z.number().describe('Character position (0-indexed)'),
        },
    },
    async ({file, line, character}) => {
        const fullPath = updateFile(file);
        const sourceFile = services.getProgram()?.getSourceFile(fullPath);
        if (!sourceFile) {
            return {content: [{type: 'text', text: 'File not found or not part of the project'}]};
        }

        const position = ts.getPositionOfLineAndCharacter(sourceFile, line, character);
        const quickInfo = services.getQuickInfoAtPosition(fullPath, position);

        if (!quickInfo) {
            return {content: [{type: 'text', text: 'No hover information available'}]};
        }

        const display = ts.displayPartsToString(quickInfo.displayParts);
        const docs = ts.displayPartsToString(quickInfo.documentation);

        let responseText = `
${display}
`;
        if (docs) {
            responseText += `
${docs}`;
        }

        return {
            content: [{type: 'text', text: responseText}],
        };
    },
);

server.registerTool(
    'definition',
    {
        description: 'Get definition location for a symbol at a specific position',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
            line: z.number().describe('Line number (0-indexed)'),
            character: z.number().describe('Character position (0-indexed)'),
        },
    },
    async ({file, line, character}) => {
        const fullPath = updateFile(file);
        const sourceFile = services.getProgram()?.getSourceFile(fullPath);
        if (!sourceFile) {
            return {content: [{type: 'text', text: 'File not found'}]};
        }

        const position = ts.getPositionOfLineAndCharacter(sourceFile, line, character);
        const definitions = services.getDefinitionAtPosition(fullPath, position);

        if (!definitions || definitions.length === 0) {
            return {content: [{type: 'text', text: 'Definition not found'}]};
        }

        const results = definitions.map((d) => {
            const defFile = services.getProgram()?.getSourceFile(d.fileName);
            if (!defFile) return `${d.fileName} (unknown position)`;
            const {line, character} = ts.getLineAndCharacterOfPosition(defFile, d.textSpan.start);
            return `${d.fileName}:${line + 1}:${character + 1}`;
        });

            return {
            content: [{type: 'text', text: `Definitions:\n${results.join('\n')}`}],
        };
    },
);

server.registerTool(
    'diagnostics',
    {
        description: 'Get TypeScript diagnostics (errors/warnings) for a file',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
        },
    },
    async ({file}) => {
        const fullPath = updateFile(file);
        const semantic = services.getSemanticDiagnostics(fullPath);
        const syntactic = services.getSyntacticDiagnostics(fullPath);
        const diagnostics = [...semantic, ...syntactic];

        if (diagnostics.length === 0) {
            return {content: [{type: 'text', text: 'No diagnostics issues found'}]};
        }

        const results = diagnostics.map((d) => {
            const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
            if (d.file && d.start !== undefined) {
                const {line, character} = ts.getLineAndCharacterOfPosition(d.file, d.start);
                return `${d.file.fileName}(${line + 1},${character + 1}): ${message}`;
            }
            return message;
        });

        return {
            content: [{type: 'text', text: results.join('\n')}],
        };
    },
);

server.registerTool(
    'references',
    {
        description: 'Find all references to a symbol at a specific position',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
            line: z.number().describe('Line number (0-indexed)'),
            character: z.number().describe('Character position (0-indexed)'),
        },
    },
    async ({file, line, character}) => {
        const fullPath = updateFile(file);
        const sourceFile = services.getProgram()?.getSourceFile(fullPath);
        if (!sourceFile) {
            return {content: [{type: 'text', text: 'File not found'}]};
        }

        const position = ts.getPositionOfLineAndCharacter(sourceFile, line, character);
        const references = services.getReferencesAtPosition(fullPath, position);

        if (!references || references.length === 0) {
            return {content: [{type: 'text', text: 'No references found'}]};
        }

        const results = references.map((r) => {
            const refFile = services.getProgram()?.getSourceFile(r.fileName);
            if (!refFile) return `${r.fileName} (unknown position)`;
            const {line, character} = ts.getLineAndCharacterOfPosition(refFile, r.textSpan.start);
            return `${r.fileName}:${line + 1}:${character + 1}`;
        });

        return {
            content: [{type: 'text', text: `References:\n${results.join('\n')}`}],
        };
    },
);

server.registerTool(
    'completions',
    {
        description: 'Get code completion suggestions at a specific position',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
            line: z.number().describe('Line number (0-indexed)'),
            character: z.number().describe('Character position (0-indexed)'),
        },
    },
    async ({file, line, character}) => {
        const fullPath = updateFile(file);
        const sourceFile = services.getProgram()?.getSourceFile(fullPath);
        if (!sourceFile) {
            return {content: [{type: 'text', text: 'File not found'}]};
        }

        const position = ts.getPositionOfLineAndCharacter(sourceFile, line, character);
        const completions = services.getCompletionsAtPosition(fullPath, position, undefined);

        if (!completions || completions.entries.length === 0) {
            return {content: [{type: 'text', text: 'No completions found'}]};
        }

        const results = completions.entries
            .sort((a, b) => {
                const sortA = a.sortText || a.name;
                const sortB = b.sortText || b.name;
                return sortA.localeCompare(sortB);
            })
            .slice(0, 50)
            .map((c) => `${c.name} (${c.kind})`);

        return {
            content: [{type: 'text', text: `Completions (top 50):\n${results.join('\n')}`}],
        };
    },
);

server.registerTool(
    'format',
    {
        description: 'Format a TypeScript file',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
        },
    },
    async ({file}) => {
        const fullPath = updateFile(file);
        const edits = services.getFormattingEditsForDocument(fullPath, {
            indentSize: 4,
            tabSize: 4,
            newLineCharacter: '\n',
            convertTabsToSpaces: true,
            insertSpaceAfterCommaDelimiter: true,
            insertSpaceAfterSemicolonInForStatements: true,
            insertSpaceBeforeAndAfterBinaryOperators: true,
            insertSpaceAfterKeywordsInControlFlowStatements: true,
            insertSpaceAfterFunctionKeywordForAnonymousFunctions: false,
            insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis: false,
            insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets: false,
            insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: true,
            insertSpaceAfterOpeningAndBeforeClosingTemplateStringBraces: false,
            insertSpaceAfterOpeningAndBeforeClosingJsxExpressionBraces: false,
            insertSpaceBeforeFunctionParenthesis: false,
            placeOpenBraceOnNewLineForFunctions: false,
            placeOpenBraceOnNewLineForControlBlocks: false,
        });

        if (!edits || edits.length === 0) {
            return {content: [{type: 'text', text: 'No formatting changes needed'}]};
        }

        // Simple application of edits (from back to front to avoid position shifts)
        let content = fs.readFileSync(fullPath, 'utf8');
        const sortedEdits = [...edits].sort((a, b) => b.span.start - a.span.start);
        for (const edit of sortedEdits) {
            content = content.slice(0, edit.span.start) + edit.newText + content.slice(edit.span.start + edit.span.length);
        }

        return {
            content: [{type: 'text', text: content}],
        };
    },
);

server.registerTool(
    'update_file',
    {
        description: 'Update the content of a file in the language service (for unsaved changes)',
        inputSchema: {
            file: z.string().describe('Path to the TypeScript file'),
            content: z.string().describe('New content of the file'),
        },
    },
    async ({file, content}) => {
        const fullPath = updateFile(file, content);
        return {
            content: [{type: 'text', text: `Updated ${fullPath} in memory`}],
        };
    },
);

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('TS MCP Server running on stdio...');
}

main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
