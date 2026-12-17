const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ts = require('typescript');

test('settings declarations distinguish raw core dates, UI patches and synchronous updater functions', () => {
    const root = path.join(__dirname, '..'), filename = path.join(root, 'src/__settingsBoundaryProbe.ts');
    const lines = [
        "import type { SettingsChange, RawSettings, SettingsUpdater } from './core/settingsUpdates';",
        "const datePatch: SettingsChange = { streamingServerWarningDismissed: new Date() };",
        "const rawPatch: SettingsChange = { streamingServerWarningDismissed: '2027-01-01T00:00:00Z' };",
        'const clear: SettingsChange = { streamingServerWarningDismissed: null };',
        'const toggle: SettingsChange = current => { const rawDate: string | null = current.streamingServerWarningDismissed; return { hideSpoilers: !current.hideSpoilers, streamingServerWarningDismissed: rawDate }; };',
        'declare const update: SettingsUpdater;',
        'const result: Promise<boolean> = update(toggle);',
        'const badAsync: SettingsChange = async current => ({ hideSpoilers: !current.hideSpoilers });',
        'const badRaw: (current: RawSettings) => Date | null = current => current.streamingServerWarningDismissed;',
        'const badBoolean: SettingsChange = current => ({ hideSpoilers: "yes" });',
        'const badColor: SettingsChange = { subtitlesTextColor: 12 };',
    ];
    const configPath = path.join(root, 'tsconfig.json'), config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    const host = ts.createCompilerHost(parsed.options), original = host.getSourceFile.bind(host);
    host.getSourceFile = (file, ...args) => file === filename ? ts.createSourceFile(file, lines.join('\n'), ts.ScriptTarget.Latest, true) : original(file, ...args);
    const program = ts.createProgram([...parsed.fileNames, filename], { ...parsed.options, noEmit: true }, host);
    const fixture = program.getSourceFile(filename), diagnostics = program.getSemanticDiagnostics(fixture);
    assert.deepEqual(diagnostics.map(diagnostic => fixture.getLineAndCharacterOfPosition(diagnostic.start).line + 1), [8, 9, 10, 11],
        diagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('\n'));
});
