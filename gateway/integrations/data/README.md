# Book sources and optional local files

This gateway catalog contains metadata only. It omits book text, PDFs, recordings, scans and cover images. The frontend includes [four credited cover thumbnails](../../../frontend/assets/books/covers/CREDITS.md). Per-edition rights and credits remain in the metadata. The software license does not grant rights to third-party content.

## Bibliographic sources

- **Directory of Open Access Books** provides 1,500 [metadata records](https://directory.doabooks.org/) marked [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) in [doab-books.json](doab-books.json). A book’s own license and any restrictions still apply. The publisher and archive tables retain the original source links, DOI, license information and file digests where available.
- **Arabic Collections Online** contributes 17,699 factual descriptions from the [NYU API](https://sites.dlib.nyu.edu/viewer/api/v1/) and [published MARC records](https://github.com/NYULibraries/aco-karms). The compressed catalog contains metadata and institutional provenance. Read [NYU’s rights information](https://aco.dlib.nyu.edu/about) before using scans. Availability and rights can vary by country and edition.
- **Open Book Publishers** has seven curated entries. The 2017 conservation edition stays metadata-only until its exact PDF is installed. [PDF instructions and attribution](pdfs/README.md) also cover the optional OpenIntro edition.

## Project Gutenberg

[classic-books.json](classic-books.json) lists 31 editions with original identifiers, source URLs, author and translator credits, hashes and any associated recording references. Confirm local rights and the [Project Gutenberg license](classics/LICENSE-PROJECT-GUTENBERG.txt) before obtaining an edition. Audio links, where present, are separate third-party sources.

To install one edition, obtain the exact plain-text file listed in its **originalTextUrl** field. For example, see [The Republic](https://www.gutenberg.org/ebooks/1497) and its [pinned text source](https://www.gutenberg.org/files/1497/1497-0.txt). Save the file outside the repository without changing its encoding or line endings. From **gateway/** run the following command with Python 3.

~~~sh
python3 integrations/install-classic.py pg-1497 /path/to/1497-0.txt
~~~

The offline compiler preserves the Gutenberg notice, adds reading-page breaks, and checks the source, formatted text and compressed asset against the recorded digests. It refuses changed editions, incompatible gzip output and existing destination files. Never change the expected hashes to bypass a mismatch. Restart the gateway to index the new edition.
