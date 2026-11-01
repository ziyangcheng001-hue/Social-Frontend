(function () {
    'use strict';

    const CACHE_NAME = 'yuni-wallpaper-win11-v1';
    const CACHE_PREFIXES = ['yuni-wallpaper-', 'yuni-login-wallpaper-'];
    const VIDEO_PATH = '/内置文件/视频/Win11%20Pro.mp4?v=20260727-win11-1';
    const VIDEO_URL = new URL(VIDEO_PATH, document.baseURI).href;
    let sharedBlobPromise = null;
    let downloadNotice = null;

    function updateDownloadNotice(progress, complete) {
        if (!downloadNotice) {
            const style = document.createElement('style');
            style.textContent = '.wallpaper-download-notice{position:fixed;z-index:9000;left:50%;bottom:24px;transform:translate(-50%,12px);width:min(360px,calc(100% - 32px));padding:13px 15px;border:1px solid rgba(255,255,255,.7);border-radius:18px;background:rgba(255,255,255,.9);box-shadow:0 12px 36px rgba(0,0,0,.16);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);color:#202124;font:600 13px/1.45 system-ui,sans-serif;opacity:0;transition:opacity .2s ease,transform .2s ease;pointer-events:none}.wallpaper-download-notice.show{opacity:1;transform:translate(-50%,0)}.wallpaper-download-notice-track{height:4px;margin-top:9px;border-radius:4px;background:rgba(0,0,0,.1);overflow:hidden}.wallpaper-download-notice-bar{height:100%;border-radius:inherit;background:#1688f8;transform-origin:left;transition:transform .16s linear}';
            document.head.appendChild(style);
            downloadNotice = document.createElement('div');
            downloadNotice.className = 'wallpaper-download-notice';
            downloadNotice.innerHTML = '<div class="wallpaper-download-notice-text"></div><div class="wallpaper-download-notice-track"><div class="wallpaper-download-notice-bar"></div></div>';
            document.body.appendChild(downloadNotice);
        }
        const percent = Math.max(0, Math.min(100, Math.round(progress || 0)));
        downloadNotice.querySelector('.wallpaper-download-notice-text').textContent = complete
            ? '动态壁纸已保存到本地，下次会直接加载'
            : `首次加载动态壁纸，正在下载到本地 ${percent}%`;
        downloadNotice.querySelector('.wallpaper-download-notice-bar').style.transform = `scaleX(${percent / 100})`;
        downloadNotice.classList.add('show');
        if (complete) {
            setTimeout(() => downloadNotice && downloadNotice.classList.remove('show'), 1800);
        }
    }

    async function downloadBlob(onProgress) {
        const response = await fetch(VIDEO_URL, {
            cache: 'default',
            credentials: 'same-origin'
        });
        if (!response.ok) throw new Error(`Wallpaper download failed: ${response.status}`);

        const total = Number(response.headers.get('content-length') || 0);
        if (!response.body || !total) return response.blob();

        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        let lastProgress = -3;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            received += value.byteLength;
            const progress = Math.round((received / total) * 100);
            if (progress >= 100 || progress - lastProgress >= 3) {
                lastProgress = progress;
                onProgress(progress, false);
            }
        }
        return new Blob(chunks, { type: 'video/mp4' });
    }

    async function getCachedBlob(onProgress) {
        if (!('caches' in window)) {
            updateDownloadNotice(0, false);
            const blob = await downloadBlob((progress, complete) => {
                onProgress(progress, complete);
                updateDownloadNotice(progress, false);
            });
            updateDownloadNotice(100, true);
            return blob;
        }

        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(VIDEO_URL);
        if (cached) return cached.blob();

        updateDownloadNotice(0, false);
        const blob = await downloadBlob((progress, complete) => {
            onProgress(progress, complete);
            updateDownloadNotice(progress, false);
        });
        await cache.put(VIDEO_URL, new Response(blob, {
            headers: {
                'Content-Type': 'video/mp4',
                'Content-Length': String(blob.size)
            }
        }));

        const cacheNames = await caches.keys();
        await Promise.all(cacheNames
            .filter(name => CACHE_PREFIXES.some(prefix => name.startsWith(prefix)) && name !== CACHE_NAME)
            .map(name => caches.delete(name)));
        updateDownloadNotice(100, true);
        return blob;
    }

    function attach(video, options = {}) {
        if (!video) return null;

        const progressElement = options.progressElement || null;
        let enabled = options.enabled !== false;
        let objectUrl = '';
        let defaultVideoUrl = '';
        let startPromise = null;

        function setProgress(value, complete) {
            if (!progressElement) return;
            const percent = Math.max(0, Math.min(100, Math.round(value)));
            progressElement.setAttribute('aria-valuenow', String(percent));
            progressElement.classList.toggle('active', !complete);
            progressElement.classList.toggle('complete', complete);
            const bar = progressElement.querySelector('span');
            if (bar) bar.style.transform = `scaleX(${percent / 100})`;
        }

        function updateVisibility() {
            video.style.display = enabled ? 'block' : 'none';
            video.style.opacity = enabled && video.src ? '1' : '0';
            document.body.classList.toggle('wallpaper-on', enabled);
            if (!enabled) video.pause();
        }

        async function start() {
            if (startPromise) return startPromise;
            startPromise = (async () => {
                try {
                    video.muted = true;
                    if (window.location.protocol === 'file:') {
                        video.src = '内置文件/视频/Win11 Pro.mp4';
                    } else {
                        setProgress(0, false);
                        sharedBlobPromise ||= getCachedBlob(setProgress);
                        const blob = await sharedBlobPromise;
                        objectUrl = URL.createObjectURL(blob);
                        video.src = objectUrl;
                    }
                    defaultVideoUrl = video.src;
                    setProgress(100, true);
                    updateVisibility();
                    if (enabled) await video.play().catch(() => {});
                } catch (error) {
                    setProgress(0, true);
                    console.warn('Dynamic wallpaper unavailable:', error);
                }
            })();
            return startPromise;
        }

        function setEnabled(value) {
            enabled = Boolean(value);
            updateVisibility();
            if (enabled) {
                start();
                if (video.src) video.play().catch(() => {});
            }
        }

        function restore() {
            if (!defaultVideoUrl) return start().then(() => {
                if (defaultVideoUrl) return restore();
            });
            if (video.src !== defaultVideoUrl) {
                video.src = defaultVideoUrl;
                video.load();
            }
            updateVisibility();
            if (enabled) video.play().catch(() => {});
            return Promise.resolve();
        }

        video.addEventListener('error', () => {
            video.style.opacity = '0';
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) video.pause();
            else if (enabled && video.src) video.play().catch(() => {});
        });
        window.addEventListener('pagehide', () => {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        }, { once: true });

        updateVisibility();
        return { start, setEnabled, restore };
    }

    window.YuNiWallpaper = { attach };
})();
