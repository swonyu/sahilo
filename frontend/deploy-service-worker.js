// Retire previously installed offline workers for this authenticated website.
// App bundles are fetched through the login gateway; browser profile data stays.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) await caches.delete(name);
        await self.registration.unregister();
        // Existing players keep running. The next user-directed navigation
        // fetches the current authenticated app without a forced reload.
    })());
});
