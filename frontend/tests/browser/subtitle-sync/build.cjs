// Build a local-only real-media fixture. No network or provider media is used.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const webpack = require('webpack');
const root = path.resolve(__dirname, '../../..');
const output = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'streamio-subtitle-browser-'));
fs.mkdirSync(output, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'index.html'), path.join(output, 'index.html'));
const media = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=10', '-t', '5', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', path.join(output, 'clock.mp4')], { stdio: 'inherit' });
if (media.error || media.status !== 0) throw media.error || new Error('Local ffmpeg fixture generation failed');
webpack({ mode: 'development', entry: path.join(__dirname, 'entry.js'), output: { path: output, filename: 'bundle.js' }, resolve: { modules: [path.join(root, 'node_modules'), 'node_modules'] }, devtool: false }, (error, stats) => {
    if (error) throw error;
    if (stats.hasErrors()) { console.error(stats.toString({ all: false, errors: true })); process.exitCode = 1; return; }
    console.log(`Local fixture built: ${output}\nServe with python3 -m http.server 8767 --bind 127.0.0.1 --directory ${JSON.stringify(output)} and open http://127.0.0.1:8767/`);
});
