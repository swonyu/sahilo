// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// One bounded canvas, with no audio, assets, DOM particles or background work.
function animateHearts(canvas, { requestFrame = requestAnimationFrame, cancelFrame = cancelAnimationFrame,
    now = () => performance.now(), width = innerWidth, height = innerHeight, pixelRatio = devicePixelRatio || 1 } = {}) {
    const context = canvas.getContext('2d');
    if (!context) return () => undefined;
    const scale = Math.min(1, 1920 / width, 1080 / height) * Math.min(pixelRatio, 2);
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    context.scale(scale, scale);
    const started = now(), colors = ['#ff8d9b', '#ef6381', '#ffb5bd', '#dd516f'];
    const hearts = Array.from({ length: 72 }, (_, n) => ({ x: (n * 0.61803398875 % 1) * width,
        y: (n * 0.41421356237 % 1) * height, size: 8 + n % 13, speed: 28 + n % 47, color: colors[n % colors.length] }));
    let frame, stopped = false;
    const heart = (x, y, size) => {
        context.beginPath(); context.moveTo(x, y + size * 0.3);
        context.bezierCurveTo(x - size, y - size * 0.45, x - size * 0.7, y - size, x, y - size * 0.4);
        context.bezierCurveTo(x + size * 0.7, y - size, x + size, y - size * 0.45, x, y + size * 0.3);
        context.fill();
    };
    const draw = () => {
        if (stopped) return;
        const seconds = (now() - started) / 1000;
        context.clearRect(0, 0, width, height);
        if (seconds >= 5) return;
        context.globalAlpha = Math.min(0.8, seconds * 2, (5 - seconds) * 0.8);
        for (const particle of hearts) {
            context.fillStyle = particle.color;
            heart(particle.x + Math.sin(seconds + particle.y) * 18, (particle.y - seconds * particle.speed + height) % height, particle.size);
        }
        for (let burst = 0; burst < 3; burst++) {
            const age = seconds - 0.35 - burst * 0.8;
            if (age < 0 || age > 2) continue;
            const radius = age * 90, x = width * (0.25 + burst * 0.25), y = height * (0.35 + (burst % 2) * 0.2);
            context.globalAlpha = Math.max(0, (2 - age) * 0.4);
            context.fillStyle = colors[burst]; context.strokeStyle = colors[burst]; context.lineWidth = 1.5;
            for (let ray = 0; ray < 16; ray++) {
                const angle = ray * Math.PI / 8;
                context.beginPath(); context.moveTo(x + Math.cos(angle) * radius * 0.7, y + Math.sin(angle) * radius * 0.7);
                context.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius); context.stroke();
                heart(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, 5);
            }
        }
        frame = requestFrame(draw);
    };
    frame = requestFrame(draw);
    return () => { stopped = true; cancelFrame(frame); context.clearRect(0, 0, width, height); canvas.width = 0; canvas.height = 0; };
}
module.exports = { animateHearts };
