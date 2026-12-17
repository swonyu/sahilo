(() => {
  const params = new URLSearchParams(window.location.search);
  const isbnValues = params.getAll('isbn');
  const pageValues = params.getAll('page');
  const unknownParameters = Array.from(params.keys()).some(key => key !== 'isbn' && key !== 'page');
  const isbn = isbnValues.length === 1 ? isbnValues[0].replace(/[ -]/g, '').toUpperCase() : '';
  const pageValue = pageValues.length === 1 ? Number(pageValues[0]) : NaN;
  const startPage = Number.isInteger(pageValue) && pageValue >= 1 && pageValue <= 9999 ? pageValue : null;
  const status = document.getElementById('status');
  const retry = document.getElementById('retry');
  const canvas = document.getElementById('viewerCanvas');
  const link = document.getElementById('googleBooksLink');
  const isbn10 = /^\d{9}[\dX]$/;
  const isbn13 = /^\d{13}$/;
  let attempt = 0;
  let timeoutId;
  let progressId;
  let viewer;
  let lastPage = null;
  let done = false;
  let apiRequested = false;

  function isValidIsbn(value) {
    if (isbn10.test(value)) {
      return value.split('').reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11 === 0;
    }
    return isbn13.test(value) && value.split('').reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0;
  }

  function emit(state, page) {
    if (window.parent === window || !window.location.origin || window.location.origin === 'null') return;
    const message = { type: 'streamio-publisher-preview', isbn, status: state };
    if (Number.isInteger(page) && page >= 1 && page <= 9999) message.page = page;
    window.parent.postMessage(message, window.location.origin);
  }

  function stopProgress() {
    if (progressId) window.clearInterval(progressId);
    progressId = undefined;
  }

  function fail(message, state = 'unavailable') {
    done = true;
    window.clearTimeout(timeoutId);
    stopProgress();
    canvas.hidden = true;
    status.textContent = message;
    retry.hidden = false;
    emit(state);
  }

  function reportPage(force = false) {
    if (!viewer) {
      if (force) emit('loaded');
      return;
    }
    let page;
    try {
      if (viewer.isLoaded && !viewer.isLoaded()) {
        if (force) emit('loaded');
        return;
      }
      page = Number(viewer.getPageNumber());
    } catch {
      if (force) emit('loaded');
      return;
    }
    if (!Number.isInteger(page) || page < 1 || page > 9999) {
      if (force) emit('loaded');
      return;
    }
    if (page === lastPage && !force) return;
    lastPage = page;
    emit('loaded', page);
  }

  function begin() {
    attempt += 1;
    const currentAttempt = attempt;
    done = false;
    lastPage = null;
    stopProgress();
    retry.hidden = true;
    canvas.hidden = false;
    canvas.replaceChildren();
    link.hidden = true;
    status.textContent = 'Loading preview…';
    if (!isValidIsbn(isbn)) return fail('Enter a valid ISBN to check for a preview.', 'invalid');
    link.href = `https://books.google.com/books?vid=ISBN${encodeURIComponent(isbn)}`;
    timeoutId = window.setTimeout(() => {
      if (attempt === currentAttempt && !done) fail('The preview did not load. It may be unavailable here. Try again.', 'timeout');
    }, 20000);

    const initializeViewer = () => {
      if (attempt !== currentAttempt || done) return;
      try {
        if (!window.google?.books?.DefaultViewer) throw new Error('viewer_unavailable');
        viewer = new window.google.books.DefaultViewer(canvas);
        viewer.load(`ISBN:${isbn}`, () => {
          if (attempt === currentAttempt && !done) fail('No Google Books preview is available for this ISBN in your location.');
        }, () => {
          if (attempt !== currentAttempt || done) return;
          done = true;
          window.clearTimeout(timeoutId);
          status.textContent = 'Preview supplied by Google Books. Page access can vary by location.';
          link.hidden = false;
          if (startPage !== null) viewer.goToPage(startPage);
          emit('loaded');
          reportPage(true);
          stopProgress();
          progressId = window.setInterval(reportPage, 1000);
        });
      } catch {
        if (attempt === currentAttempt && !done) fail('Google Books preview could not be opened. Try again.', 'error');
      }
    };

    const connectApi = () => {
      if (attempt !== currentAttempt || done) return;
      const books = window.google?.books;
      if (typeof books?.DefaultViewer === 'function') {
        initializeViewer();
        return;
      }
      if (!apiRequested && typeof books?.load === 'function' && typeof books?.setOnLoadCallback === 'function') {
        apiRequested = true;
        books.load({ language: 'en' });
        books.setOnLoadCallback(initializeViewer);
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://www.google.com/books/jsapi.js';
      script.referrerPolicy = 'no-referrer';
      script.onload = () => {
        if (attempt !== currentAttempt || done) return;
        const loadedBooks = window.google?.books;
        if (typeof loadedBooks?.load === 'function' && typeof loadedBooks?.setOnLoadCallback === 'function') {
          apiRequested = true;
          loadedBooks.load({ language: 'en' });
          loadedBooks.setOnLoadCallback(initializeViewer);
        } else if (typeof loadedBooks?.DefaultViewer === 'function') {
          initializeViewer();
        } else if (attempt === currentAttempt && !done) {
          fail('Google Books preview is unavailable right now. Try again.', 'error');
        }
      };
      script.onerror = () => {
        if (attempt === currentAttempt && !done) fail('Google Books preview is unavailable right now. Try again.', 'error');
      };
      document.head.append(script);
    };
    try {
      connectApi();
    } catch {
      if (attempt === currentAttempt && !done) fail('Google Books preview could not be opened. Try again.', 'error');
    }
  }

  retry.addEventListener('click', begin);
  window.addEventListener('pagehide', () => {
    window.clearTimeout(timeoutId);
    stopProgress();
  }, { once: true });
  window.addEventListener('unload', () => {
    window.clearTimeout(timeoutId);
    stopProgress();
  }, { once: true });

  if (unknownParameters || params.getAll('page').length > 1 || params.getAll('isbn').length > 1) {
    fail('This preview link is invalid.', 'invalid');
  } else {
    begin();
  }
})();
