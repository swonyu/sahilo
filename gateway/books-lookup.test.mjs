import assert from 'node:assert/strict';
import test from 'node:test';
import { createBookCatalogue } from './integrations/books-catalogue.mjs';

test('Before Computers keeps both source records for the same title', () => {
  const catalogue = createBookCatalogue();
  const { books, total } = catalogue.browse({ q: 'Before Computers' });
  assert.equal(total, 2);
  assert.deepEqual(books.map(book => book.providerId).sort(), ['doab', 'obp']);
  assert.equal(books[0].title, books[1].title);
  assert.notEqual(books[0].sourceUrl, books[1].sourceUrl);
  for (const book of books) {
    const filtered = catalogue.browse({ q: 'Before Computers', source: book.providerId });
    assert.deepEqual(filtered.books.map(match => match.id), [book.id]);
  }
});
