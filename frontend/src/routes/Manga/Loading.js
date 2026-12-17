const React = require('react');
const { useTranslation } = require('react-i18next');
const { MainNavBars } = require('stremio/components');
const styles = require('./Manga.less');

const MangaLoading = () => {
    const { i18n } = useTranslation();
    const isArabic = i18n.language?.startsWith('ar');
    return (
        <MainNavBars className={styles['manga-route']} route={'manga'}>
            <div className={styles['reader-area']} aria-busy={'true'}>
                <div className={styles['reader-message']} role={'status'}>
                    <p>{isArabic ? 'جارٍ فتح قارئ المانغا…' : 'Opening the Manga reader…'}</p>
                </div>
            </div>
        </MainNavBars>
    );
};

module.exports = MangaLoading;
