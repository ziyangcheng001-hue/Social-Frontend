(function () {
    const elements = document.querySelectorAll('[data-liquid], input[type="text"], input[type="password"], input[type="email"]');
    elements.forEach(function (glass) {
        glass.classList.add('liquid-glass-ready');
        glass.addEventListener('pointermove', function (event) {
            const rect = glass.getBoundingClientRect();
            const x = ((event.clientX - rect.left) / rect.width) * 100;
            const y = ((event.clientY - rect.top) / rect.height) * 100;
            glass.style.setProperty('--glass-x', x.toFixed(1) + '%');
            glass.style.setProperty('--glass-y', y.toFixed(1) + '%');
        }, { passive: true });

        glass.addEventListener('pointerleave', function () {
            glass.style.setProperty('--glass-x', '50%');
            glass.style.setProperty('--glass-y', '20%');
        }, { passive: true });
    });
})();
