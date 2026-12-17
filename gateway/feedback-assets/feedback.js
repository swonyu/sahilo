(() => {
  'use strict';
  const form = document.querySelector('#feedback-form');
  if (!form) return;
  const formContext = form.dataset.context || ''; 
  const input = document.querySelector('#pictures');
  const text = document.querySelector('#feedback-text');
  const record = document.querySelector('#record');
  const result = document.querySelector('#result');
  const status = document.querySelector('#recording-status');
  const send = document.querySelector('#send');
  const attachments = document.querySelector('#attachments');
  let files = [], recorder, stream, chunks = [], timer, started = 0, recorderBytes = 0;
  let busy = false, requestingMic = false, closing = false, discard = false, processingImages = false, stopping = false;
  let sendController;
  const urls = new Set(), imageUrls = new Set(), readers = new Set();
  const supported = navigator.mediaDevices?.getUserMedia && window.MediaRecorder;
  const syncControls = () => {
    send.disabled = closing || busy || processingImages || requestingMic || stopping || recorder?.state === 'recording';
    record.disabled = closing || !supported || busy || (processingImages && recorder?.state !== 'recording') || requestingMic || stopping;
    input.disabled = closing || busy || processingImages;
    text.disabled = closing || busy;
  };
  const say = (message, error = false) => { result.textContent = message; result.className = error ? 'error' : ''; };
  const freeUrls = () => { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); };
  const renderFiles = () => {
    freeUrls(); attachments.replaceChildren();
    for (const [i, item] of files.entries()) {
      const row = document.createElement('div'); row.className = 'attachment';
      const url = URL.createObjectURL(item.file); urls.add(url);
      const preview = document.createElement(item.kind === 'image' ? 'img' : 'audio');
      preview.src = url;
      if (item.kind === 'image') preview.alt = 'Selected picture';
      else preview.controls = true;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'secondary';
      remove.textContent = item.kind === 'image' ? 'Remove picture' : 'Remove voice note'; remove.disabled = busy;
      remove.addEventListener('click', () => { files.splice(i, 1); renderFiles(); });
      row.append(preview, remove); attachments.append(row);
    }
  };
  const tracksOff = () => { stream?.getTracks().forEach(track => track.stop()); stream = undefined; };
  const stop = (drop = false) => {
    discard = drop; clearInterval(timer);
    if (recorder && recorder.state !== 'inactive') { stopping = true; syncControls(); recorder.stop(); }
    else tracksOff();
  };
  const cleanup = () => {
    closing = true; stop(true); tracksOff(); chunks = []; sendController?.abort();
    for (const reader of readers) reader.abort();
    for (const url of imageUrls) URL.revokeObjectURL(url);
    imageUrls.clear(); freeUrls(); syncControls();
  };
  const close = event => {
    if (sendController) { event?.preventDefault(); say('Your report is sending. Please wait.'); return; }
    if ((busy || processingImages || stopping || text.value.trim() || files.length || requestingMic || recorder?.state === 'recording') && !window.confirm('Discard this unsent feedback?')) { event?.preventDefault(); return; }
    cleanup();
    if (window.parent !== window) { event?.preventDefault(); window.parent.postMessage({ type: 'streamio:feedback-close' }, location.origin); }
  };
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', close));
  window.addEventListener('message', event => {
    if (event.origin === location.origin && event.source === window.parent && event.data?.type === 'streamio:feedback-request-close') close();
  });
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && window.parent !== window) { event.preventDefault(); close(event); } });
  window.addEventListener('pagehide', cleanup);
  window.addEventListener('beforeunload', event => { if (!closing && (busy || processingImages || stopping || text.value.trim() || files.length || requestingMic || recorder?.state === 'recording')) { event.preventDefault(); event.returnValue = ''; } });
  input.addEventListener('change', async () => {
    if (closing || busy || processingImages) return;
    const chosen = Array.from(input.files || []); input.value = '';
    if (files.filter(f => f.kind === 'image').length + chosen.length > 2) return say('Choose at most two pictures.', true);
    if (chosen.some(f => !['image/png', 'image/jpeg', 'image/webp'].includes(f.type) || f.size > 2 * 1024 * 1024)) return say('Choose PNG, JPEG or WebP pictures, up to 2 MB each.', true);
    if (!chosen.length) return;
    processingImages = true; syncControls();
    // Decode/re-encode uploads to remove EXIF location metadata and malformed content.
    try {
      const sanitized = [];
      for (const file of chosen) {
        const url = URL.createObjectURL(file); imageUrls.add(url);
        try {
          const image = new Image(); image.src = url; await image.decode();
          if (closing) return;
          if (!image.width || !image.height || image.width * image.height > 40000000) throw new Error('Picture dimensions are too large.');
          const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas'); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
          if (closing) return;
          if (!blob || blob.size > 2 * 1024 * 1024) throw new Error('Picture is too large. Please crop it first.');
          sanitized.push({ kind: 'image', file: blob });
        } finally { URL.revokeObjectURL(url); imageUrls.delete(url); }
      }
      if (closing || busy) return;
      files.push(...sanitized); renderFiles(); say('');
    } catch (error) { if (!closing) say(error.message || 'This picture could not be read.', true); }
    finally { processingImages = false; syncControls(); }
  });
  if (!supported) { record.disabled = true; record.textContent = 'Voice recording unavailable'; status.textContent = 'You can still send text and pictures.'; }
  record.addEventListener('click', async () => {
    if (closing || requestingMic || busy || stopping || !supported) return;
    if (recorder?.state === 'recording') { stop(); return; }
    if (processingImages) return;
    if (files.some(f => f.kind === 'voice')) return say('Remove your existing voice note before recording another.', true);
    requestingMic = true; syncControls(); say(''); status.textContent = 'Allow microphone access to record. Nothing is sent until you press Send feedback.';
    try {
      // Permission is requested only after this explicit click, never on load.
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (closing) { tracksOff(); return; }
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) { tracksOff(); throw new Error('This browser does not support a compatible voice format.'); }
      recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 }); chunks = []; recorderBytes = 0; discard = false;
      recorder.addEventListener('dataavailable', event => {
        if (closing || discard) return;
        recorderBytes += event.data.size;
        if (recorderBytes > 4 * 1024 * 1024) { stop(true); say('Voice note exceeded 4 MB. Please record a shorter note.', true); }
        else if (event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener('stop', () => {
        tracksOff(); clearInterval(timer); stopping = false;
        const captured = !discard && !closing && chunks.length > 0;
        if (captured) { files.push({ kind: 'voice', file: new Blob(chunks, { type: mimeType }) }); renderFiles(); }
        else if (!discard && !closing) say('No audio was captured. Try recording again or send text and pictures.', true);
        chunks = []; record.textContent = '● Record voice note';
        if (!closing) status.textContent = captured ? 'Recording stopped. Listen before sending.' : '';
        syncControls();
      });
      recorder.addEventListener('error', () => { stop(true); record.textContent = '● Record voice note'; status.textContent = ''; syncControls(); if (!closing) say('Recording failed. You can still send text and pictures.', true); });
      recorder.start(500); started = Date.now(); record.textContent = '■ Stop recording';
      status.textContent = 'Recording 0:00 / 1:00';
      timer = setInterval(() => { const seconds = Math.floor((Date.now() - started) / 1000); status.textContent = `Recording ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} / 1:00`; if (seconds >= 60) stop(); }, 250);
    } catch (error) { tracksOff(); status.textContent = ''; if (!closing) say(error.name === 'NotAllowedError' ? 'Microphone access was not allowed. You can still send text and pictures.' : (error.message || 'Recording could not start.'), true); }
    finally { requestingMic = false; syncControls(); }
  });
  const base64 = file => new Promise((resolve, reject) => {
    const reader = new FileReader(); readers.add(reader);
    const done = error => { readers.delete(reader); if (error) reject(error); else resolve(String(reader.result).split(',')[1]); };
    reader.onload = () => done();
    reader.onerror = () => done(new Error('An attachment could not be read. Remove it and try again.'));
    reader.onabort = () => done(new Error('Attachment reading was cancelled.'));
    try { reader.readAsDataURL(file); } catch (_) { reader.onerror(); }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (closing || busy) return;
    if (processingImages) return say('Wait for your pictures to finish processing before sending.', true);
    if (requestingMic || stopping || recorder?.state === 'recording') return say('Stop recording and wait for the voice note before sending.', true);
    if (!text.value.trim() && !files.length) return say('Write a message or add an attachment.', true);
    if (!document.querySelector('#consent').checked) return say('Please accept the privacy notice.', true);
    busy = true; syncControls(); renderFiles(); say('Sending…');
    try {
      const payload = { text: text.value, consent: true, files: await Promise.all(files.map(async item => ({ kind: item.kind, data: await base64(item.file) }))) };
      if (closing) return;
      sendController = new AbortController();
      const response = await fetch('/feedback/api/reports', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Streamio-Feedback-Context': formContext }, body: JSON.stringify(payload), signal: sendController.signal });
      const body = await response.json().catch(() => ({}));
      if (closing) return;
      if (!response.ok) throw new Error(body?.error || (response.status === 401 ? 'Your session expired. Sign in again before sending.' : 'The report was not confirmed. Check My reports before retrying.'));
      if (typeof body?.id !== 'string' || body.id.length < 8 || typeof body.message !== 'string') throw new Error('The report was not confirmed. Check My reports before retrying.');
      text.value = ''; files = []; document.querySelector('#consent').checked = false; renderFiles(); say(`${body.message} Report ${body.id.slice(0, 8)}.`);
    } catch (error) { if (!closing) say(error.message || 'Connection interrupted. Check My reports before retrying to avoid duplicates.', true); }
    finally { sendController = undefined; busy = false; syncControls(); if (!closing) renderFiles(); }
  });
  text.focus();
})();
