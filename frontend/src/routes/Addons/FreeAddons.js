// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const freeAddons = require('./freeAddonPicks');
const { matchesAddonSearch, findInstalledAddon } = require('./addonCapabilities');
const styles = require('./styles');

const FreeAddons = ({ search, onReview, installedAddons = [], serverAddons = false }) => {
    const searching = Boolean(String(search || '').trim());
    const options = freeAddons.filter((option) => (!serverAddons || !option.personalOnly) && matchesAddonSearch(option, search));
    const starter = options.filter((option) => option.group === 'starter');
    const optional = options.filter((option) => option.group === 'optional');
    const more = options.filter((option) => !option.group);
    const renderOptions = (choices) => React.createElement('ul', null,
        choices.map((option) => {
            const installed = findInstalledAddon(option, installedAddons);
            const reviewLabel = installed ? 'Review installed' : 'Review add-on';
            return <li key={option.transportUrl || option.setupUrl}>
                <div>
                    <h3>{option.name}</h3>
                    {installed && <span className={styles['installed-note']}>Already installed</span>}
                    <p>{option.description}</p>
                </div>
                {option.setupUrl ?
                    <a className={styles['setup-link']} href={option.setupUrl} target={'_blank'} rel={'noopener noreferrer'}
                        aria-label={`Open setup: ${option.name} (opens in a new tab)`}>Open setup</a> :
                    <button type={'button'} aria-label={`${reviewLabel}: ${option.name}`}
                        onClick={() => onReview(installed?.transportUrl || option.transportUrl)}>{reviewLabel}</button>}
            </li>;
        })
    );
    return (
        <details className={styles['free-addons']} open={searching || undefined}>
            <summary>Source suggestions</summary>
            <div className={styles['free-addons-content']}>
                <p>Start with title information and subtitles. Add optional catalogues when you want another way to browse.</p>
                <p>Reviewing contacts the provider; providers receive your IP address and requested IDs. Retention is usually unspecified;
                    installation stays separate.</p>
                {starter.length > 0 && <section aria-label={'Start here'}>
                    <h2>Start here</h2>
                    {renderOptions(starter)}
                </section>}
                {optional.length > 0 && <details open={searching || undefined}>
                    <summary>Optional browsing ({optional.length})</summary>
                    {renderOptions(optional)}
                </details>}
                {more.length > 0 && <details open={searching || undefined}>
                    <summary>More catalogues and subtitles ({more.length})</summary>
                    <p>Open setup visits the provider in a new tab and shares your IP address. Choose the free features described below
                        and keep saved account configurations private.</p>
                    {renderOptions(more)}
                </details>}
                {options.length === 0 && <p role={'status'}>No source suggestions match your search. Try a name, catalogue or subtitles.</p>}
            </div>
        </details>
    );
};

FreeAddons.propTypes = {
    search: PropTypes.string,
    onReview: PropTypes.func.isRequired,
    installedAddons: PropTypes.array,
    serverAddons: PropTypes.bool,
};

module.exports = FreeAddons;
