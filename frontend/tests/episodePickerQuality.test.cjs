const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');

const load = (file, dependencies) => {
    const filename = path.join(__dirname, '../src', file);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw Error(`Unexpected dependency ${name}`);
    } }, { filename });
    return module.exports.default;
};
const useSeasons = load('common/useSeasons.ts', {
    react: { useMemo: fn => fn() },
    'react-i18next': { useTranslation: () => ({ t: (key, args) => args ? `${key}:${args.season}` : key }) },
});
const videos = [
    { id: 'special', season: 0, episode: 1 },
    { id: 'regular-first', season: 1, episode: 1 },
    { id: 'regular-next', season: 2, episode: 1 },
];

test('reopening an anime or series retains the last watched special season', () => {
    const result = useSeasons(videos, null, { state: { video_id: 'special' } });
    assert.equal(result.selectedSeason, 0);
    assert.deepEqual(Array.from(result.videos, video => video.id), ['special']);
});
test('explicit season selection still wins over resume and absent history defaults to season one', () => {
    assert.equal(useSeasons(videos, 1, { state: { video_id: 'special' } }).selectedSeason, 1);
    assert.equal(useSeasons(videos, 0, { state: { video_id: 'regular-next' } }).selectedSeason, 0);
    assert.equal(useSeasons(videos, null, { state: { video_id: 'regular-next' } }).selectedSeason, 2);
    assert.equal(useSeasons(videos, null, { state: { video_id: 'missing' } }).selectedSeason, 1);
    assert.equal(useSeasons([videos[0]], null, null).selectedSeason, 0);
    assert.equal(useSeasons([], null, null).selectedSeason, null);
});

const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes)
    : React.isValidElement(tree) ? [tree, ...nodes(tree.props.children)] : [];
let nextId = 0;
const numberInput = () => {
    let stored;
    let initialized = false;
    const id = `number-input-${++nextId}`;
    const hooks = { ...React, useId: () => id, useCallback: fn => fn,
        useState: initial => {
            if (!initialized) { stored = initial; initialized = true; }
            return [stored, value => { stored = value; }];
        }, forwardRef: component => component, memo: component => component };
    const Component = load('components/NumberInput/NumberInput.tsx', {
        react: hooks, '@stremio/stremio-icons/react': 'Icon', classnames: () => '',
        './NumberInput.less': {}, '../Button': 'Button',
    });
    return props => {
        const all = nodes(Component(props, null));
        return { input: all.find(node => node.type === 'input'),
            label: all.find(node => node.type === 'label'), buttons: all.filter(node => node.type === 'Button') };
    };
};

test('numeric episode fields expose their visible label, unique identity and native bounds', () => {
    const season = numberInput()({ label: 'Season', min: 0, max: 20, defaultValue: 1, showButtons: true });
    const episode = numberInput()({ label: 'Episode', min: 1, defaultValue: 2, showButtons: true });
    assert.ok(season.label, 'the visible label must be programmatically associated');
    assert.equal(season.label.props.htmlFor, season.input.props.id);
    assert.equal(season.label.props.children, 'Season');
    assert.notEqual(season.input.props.id, episode.input.props.id);
    assert.equal(season.input.props.min, 0);
    assert.equal(season.input.props.max, 20);
    assert.equal(episode.input.props.min, 1);
    assert.equal(season.input.props.label, undefined, 'component label is not an HTML input attribute');
    assert.equal(season.input.props.tabIndex, 0);
});
test('increase and decrease actions identify the field they change', () => {
    const result = numberInput()({ label: 'Episode', min: 1, defaultValue: 1, showButtons: true });
    assert.deepEqual(result.buttons.map(button => button.props['aria-label']), ['Decrease Episode', 'Increase Episode']);
    assert.equal(result.buttons[0].props.disabled, true);
    assert.equal(Boolean(result.buttons[1].props.disabled), false);
});
test('caller identity, accessible names, controlled value and change callback stay intact', () => {
    const changes = [];
    const result = numberInput()({ id: 'custom-episode', label: 'Episode', 'aria-label': 'Episode number',
        value: 4, min: 1, max: 10, showButtons: true, onChange: event => changes.push(event.target.value) });
    assert.equal(result.input.props.id, 'custom-episode');
    assert.equal(result.label.props.htmlFor, 'custom-episode');
    assert.equal(result.input.props['aria-label'], 'Episode number');
    assert.equal(result.input.props.value, 4);
    result.buttons[1].props.onClick();
    assert.deepEqual(changes, ['5']);
});
test('uncontrolled numeric changes retain clamping and the existing string event value', () => {
    const changes = [];
    const render = numberInput();
    const props = { label: 'Episode', defaultValue: 2, min: 1, max: 3, showButtons: true,
        onChange: event => changes.push(event.target.value) };
    render(props).buttons[1].props.onClick();
    assert.equal(render(props).input.props.value, 3);
    assert.equal(render(props).buttons[1].props.disabled, true);
    render(props).input.props.onChange({ target: { valueAsNumber: 0 } });
    assert.equal(render(props).input.props.value, 1);
    assert.deepEqual(changes, ['3', '1']);
});
test('numeric input preserves caller keyboard and submit handlers', () => {
    const calls = [];
    const event = { key: 'Enter' };
    const result = numberInput()({ label: 'Episode', onKeyDown: e => calls.push(['key', e]),
        onSubmit: e => calls.push(['submit', e]) });
    result.input.props.onKeyDown(event);
    assert.deepEqual(calls, [['key', event], ['submit', event]]);
});


test('mixed metadata exposes declared unnumbered videos separately from numbered seasons and Specials', () => {
    const mixed = [...videos, { id: 'ova', title: 'An unnumbered special' }, { id: 'bonus', season: null }];
    const result = useSeasons(mixed, 'other', null);
    assert.equal(result.selectedSeason, 'other');
    assert.deepEqual(Array.from(result.options, option => option.value), ['1', '2', '0', 'other']);
    assert.deepEqual(Array.from(result.videos, video => video.id), ['ova', 'bonus']);
    assert.equal(result.videos[0], mixed[3], 'The original metadata identity must remain intact');
    assert.deepEqual(Array.from(useSeasons(mixed, 0, null).videos, video => video.id), ['special']);
    assert.equal(useSeasons(mixed, null, null).selectedSeason, 1);
});
test('saved and currently playing unnumbered episodes reopen their group without overriding explicit choices', () => {
    const mixed = [...videos, { id: 'ova', title: 'Unnumbered' }];
    assert.equal(useSeasons(mixed, null, { state: { video_id: 'ova' } }).selectedSeason, 'other');
    assert.equal(useSeasons(mixed, null, null, 'ova').selectedSeason, 'other');
    assert.equal(useSeasons(mixed, 0, null, 'ova').selectedSeason, 0);
    assert.equal(useSeasons(mixed, 'other', { state: { video_id: 'special' } }).selectedSeason, 'other');
    assert.equal(useSeasons([mixed[3]], null, null).selectedSeason, 'other');
    assert.equal(useSeasons([], 'other', null).selectedSeason, null);
});
