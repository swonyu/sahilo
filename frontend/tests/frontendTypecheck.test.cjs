const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const config = ts.readConfigFile(path.join(root, 'tsconfig.typecheck.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const probePath = path.join(root, 'src/__subtitle_type_probe__.ts');
const describe = (diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');

// Compile the actual production program and installed declarations. The extra
// fixture exists only in the compiler host; no source or dependency is mutated.
function compileProbe(source) {
    const host = ts.createCompilerHost(parsed.options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (filename, languageVersion, onError, shouldCreateNewSourceFile) => filename === probePath
        ? ts.createSourceFile(filename, source, languageVersion, true)
        : getSourceFile(filename, languageVersion, onError, shouldCreateNewSourceFile);
    const program = ts.createProgram([...parsed.fileNames, probePath], parsed.options, host);
    return { program, diagnostics: ts.getPreEmitDiagnostics(program) };
}

test('webpack typecheck retains strictness, library checks, ambient declarations and worker source', () => {
    assert.equal(parsed.options.noEmit, true);
    assert.equal(parsed.options.strict, true);
    assert.equal(parsed.options.skipLibCheck, false);
    assert.equal(parsed.options.checkJs, false); // Existing scope, not a claim of checking JavaScript bodies.
    assert.equal(parsed.options.moduleResolution, ts.ModuleResolutionKind.Bundler);
    assert.equal(parsed.options.module, ts.ModuleKind.ESNext);
    assert.equal(parsed.options.target, ts.ScriptTarget.ESNext);
    for (const relative of ['routes/Player/subtitleTypes.d.ts', 'routes/Player/useSubtitles.ts', 'core/createTransport.ts']) {
        assert.ok(parsed.fileNames.includes(path.join(root, 'src', relative)), relative);
    }
    assert.deepEqual(parsed.options.paths['stremio/*'], ['./src/*']);
});

test('real production types accept pending/failed/cleared subtitles, Retry tokens and useTranslation', () => {
    const { diagnostics } = compileProbe(`
import useSubtitles from 'stremio/routes/Player/useSubtitles';
import { useTranslation, Trans } from 'react-i18next';
const track: SubtitleTrack = { id: 'fixture', lang: 'ara', url: null };
const source: SubtitleSource = 'external';
const pending: ExtraSubtitlesLoadState = { id: track.id, requestId: 1, status: 'loading', reason: null, previousActive: true };
const failed: ExtraSubtitlesLoadState = { ...pending, status: 'failed', reason: 'timeout' };
const cleared: ExtraSubtitlesLoadState = null;
declare const video: VideoController;
video.retryExtraSubtitlesTrack(track.id, pending.requestId);
video.setSubtitlesTrack(null);
video.setExtraSubtitlesTrack(track.id);
declare const args: UseSubtitlesArgs;
const result: UseSubtitlesResult = useSubtitles(args);
const menu: SubtitlesMenuProps = result.subtitlesMenuProps;
menu.onRetryExtraSubtitles();
const state: ExtraSubtitlesLoadState | undefined = menu.extraSubtitlesLoadState;
const { t, i18n, ready } = useTranslation('streamioSources');
const translated: string = t('showMore', { count: 2 });
const direction: 'ltr' | 'rtl' = i18n.dir('ar-AR');
void [source, failed, cleared, state, translated, direction, ready, Trans];
`);
    assert.deepEqual(diagnostics.map(describe), []);
});

test('subtitle type boundaries reject invalid sources, load states, tracks and Retry calls', () => {
    const lines = [
        "const wrongSource: SubtitleSource = 'remote';",
        "const wrongStatus: ExtraSubtitlesLoadState = { id: 'fixture', requestId: 1, status: 'ready', reason: null, previousActive: false };",
        "const wrongToken: ExtraSubtitlesLoadState = { id: 'fixture', requestId: 'old', status: 'failed', reason: null, previousActive: false };",
        "const missingToken: ExtraSubtitlesLoadState = { id: 'fixture', status: 'failed', reason: null, previousActive: false };",
        "const wrongTrack: SubtitleTrack = { id: 1, lang: 'ara' };",
        'declare const video: VideoController;',
        "video.retryExtraSubtitlesTrack('fixture');",
        "video.retryExtraSubtitlesTrack('fixture', 'old');",
        'video.setExtraSubtitlesTrack(3);',
        'declare const result: UseSubtitlesResult;',
        'result.subtitlesMenuProps.onRetryExtraSubtitles = (token: string) => {};',
        'export {};',
    ];
    const { diagnostics } = compileProbe(lines.join('\n'));
    const errors = diagnostics.map((diagnostic) => ({
        filename: diagnostic.file?.fileName,
        line: diagnostic.file && diagnostic.start !== undefined
            ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : null,
        code: diagnostic.code,
    }));
    assert.deepEqual(errors, [
        [1, 2322], [2, 2322], [3, 2322], [4, 2741], [5, 2322],
        [7, 2554], [8, 2345], [9, 2345], [11, 2322],
    ].map(([line, code]) => ({ filename: probePath, line, code })), diagnostics.map(describe).join('\n'));
});
