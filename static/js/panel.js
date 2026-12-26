        // API base URL: points to backend server
        const isWebView = window.location.protocol === 'file:';
        const configuredServer = isWebView ? localStorage.getItem('YuNi_Server') : '';
        const API = configuredServer || (isWebView ?
            'https://czy001.pythonanywhere.com/api' :
            window.location.origin + '/api');

        function resetDesktopRootScroll() {
            if (window.innerWidth > 768 && (window.scrollX !== 0 || window.scrollY !== 0)) {
                window.scrollTo(0, 0);
            }
        }
        if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
        window.addEventListener('pageshow', resetDesktopRootScroll);
        window.addEventListener('load', resetDesktopRootScroll);
        window.addEventListener('resize', resetDesktopRootScroll);
        window.addEventListener('scroll', resetDesktopRootScroll, { passive: true });

        // ── Session ──────────────────────────────────────────────────────
        let curUser = localStorage.getItem('YuNi_User');
        const authToken = localStorage.getItem('authToken') || sessionStorage.getItem('authToken') || '';

        if (!curUser || !authToken) {
            window.location.href = isWebView ? '登录.html' : '/login';
        }
        var authCurUser = curUser || null;
        const bgVideo = document.getElementById('bg-video');
        const bgMusic = document.getElementById('bg-music');
        const panelWallpaper = window.YuNiWallpaper?.attach(bgVideo, { enabled: false });
        window.authCurUser = authCurUser;
        // Expose curUser update interface for auth script
        window._setCurUser = function(uid) {
            curUser = uid;
            authCurUser = uid;
            window.authCurUser = uid;
        };

        // -- Auth: auto-attach identity token to all API requests ----------------------
        const _origFetch = window.fetch;
        window.fetch = function(url, options = {}) {
            const tok = localStorage.getItem('authToken') || sessionStorage.getItem('authToken') || '';
            if (tok && typeof url === 'string' && url.includes('/api/')) {
                options.headers = options.headers || {};
                if (options.headers instanceof Headers) {
                    options.headers.set('Authorization', 'Bearer ' + tok);
                } else {
                    options.headers['Authorization'] = 'Bearer ' + tok;
                }
            }
            return _origFetch(url, options).then(response => {
                if (response.status === 401) {
                    localStorage.removeItem('authToken');
                    sessionStorage.removeItem('authToken');
                    localStorage.removeItem('YuNi_User');
                    sessionStorage.removeItem('authUser');
                    if (!window.location.pathname.endsWith('登录.html') && !window.location.pathname.endsWith('/login')) {
                        window.location.href = isWebView ? '登录.html' : '/login';
                    }
                }
                return response;
            });
        };

        // ── State ─────────────────────────────────────────────────────────
        let users = {};
        let allPosts = [];
        let myFriends = {
            list: [],
            pending_in: [],
            pending_out: []
        };
        let myBlocks = [];
        let myGroups = {};
        let labState = {};
        let proLocalMediaUrls = { background: '', music: '' };
        let activeChatUser = null;
        let activeGroupId = null;
        let ctxPost = null;
        let activeMessageHub = 'interactions';
        let deferredInstallPrompt = null;

        let shareContext = null; // { pid } — post being shared
        let currentPage = 1;
        const PER_PAGE = 12;
        let dndOn = false;

        window.addEventListener('beforeinstallprompt', event => {
            event.preventDefault();
            deferredInstallPrompt = event;
        });
        window.addEventListener('appinstalled', () => {
            deferredInstallPrompt = null;
            toast('电脑端已安装', 'success');
        });

        async function installDesktopClient() {
            if (deferredInstallPrompt) {
                deferredInstallPrompt.prompt();
                const result = await deferredInstallPrompt.userChoice;
                if (result.outcome === 'accepted') deferredInstallPrompt = null;
                return;
            }
            const shortcut = document.createElement('a');
            shortcut.href = '/download/yuni-desktop.url';
            shortcut.download = '屿你社交.url';
            document.body.appendChild(shortcut);
            shortcut.click();
            shortcut.remove();
            toast('已下载电脑端快捷方式', 'success');
        }
        // Video background init and music interaction trigger
        let _musicStarted = false;

        function tryPlayMusic() {
            if (labState.bg_music === false) return;
            if (bgMusic && bgMusic.paused) {
                bgMusic.volume = 0.35;
                bgMusic.play().then(() => {
                    _musicStarted = true;
                }).catch(() => {});
            }
        }
        // Any interaction tries to trigger music
        document.addEventListener('click', tryPlayMusic, {
            once: false
        });
        document.addEventListener('keydown', tryPlayMusic, {
            once: false
        });
        document.addEventListener('touchstart', tryPlayMusic, {
            once: false
        });

        if (bgVideo) {
            bgVideo.onerror = function() {
                bgVideo.style.display = 'none';
            };
        }

        // ── Boot ──────────────────────────────────────────────────────────
        let _booted = false;
        let _sock = null;
        async function doBoot() {
            if (_booted) return;
            _booted = true;
            await Promise.all([syncUsers(), syncFriends(), syncBlocks(), syncGroups(), loadLab(), loadAnnouncements()]);
            await syncPosts();
            await loadProLocalMedia();
            initUI();
            applyAllSettings();
            document.documentElement.lang = _lang();
            translatePage();
            _updateSettingsTabs();
            renderExplore();
            beatHeart();
            // -- Restart stream on page restore (fixes mobile background/lock disconnect) --
            document.addEventListener('visibilitychange', function() {
                if (document.hidden) return;
                // Reconnect SSE
                if (!_sseSrc && !_fallbackPoll && window.location.protocol !== 'file:') {
                    initPushStream();
                }
                beatHeart();
                if ((activeChatUser || activeGroupId) && typeof Chat !== 'undefined' && Chat.sync) {
                    Chat.sync();
                    if (!window.chatITV) { window.chatITV = setInterval(function() { Chat.sync(); }, 2000); }
                }
            });
            // -- Unified stream (retwis-style fan-out SSE) --
            initPushStream();
            if (typeof Chat !== 'undefined' && Chat.init) await Chat.init();
            // Initialize leaderboard
            const createBtn = document.getElementById('lb-create-btn');
            if (createBtn && isAdmin) createBtn.style.display = 'inline-block';
            setInterval(checkMsgPopup, 6000);
            setInterval(refreshSocialState, 30000);
            // Draft autosave
            const pubText = document.getElementById('pub-txt');
            if (pubText) {
                pubText.addEventListener('input', () => {
                    if (labState.auto_save) {
                        localStorage.setItem(`YuNi_Draft_${curUser}`, pubText.value);
                    }
                });
            }
            initPubDropZone();
            // Presence refresh timer -- only update status dots, no list rebuild
            setInterval(() => {
                if (labState.show_online) {
                    const hovered = document.querySelector('.friend-item:hover, .conv-item:hover');
                    if (!hovered) {
                        syncUsers().then(() => {
                            // Only change presence dot color, no full renderFriends rebuild
                            document.querySelectorAll('.friend-item[data-uid]').forEach(el => {
                                const uid = el.dataset.uid;
                                const u = users[uid];
                                if (!u || !u.last_seen) return;
                                const online = (Date.now() / 1000 - u.last_seen) < 300;
                                const dot = el.querySelector('[style*="border-radius:50%"][style*="absolute"]');
                                if (dot) dot.style.background = online ? 'var(--green)' : '#999';
                                const statusEl = el.querySelector('.friend-status');
                                if (statusEl) {
                                    statusEl.textContent = online ? '在线' : '离线';
                                    statusEl.style.color = online ? 'var(--green)' : 'var(--text-3)';
                                }
                            });
                        });
                    }
                }
            }, 30000);
        }

        window.addEventListener('load', doBoot);

        // After card entrance animation, clear inline animation to free transform for hover scale
        document.addEventListener('animationend', e => {
            if (e.animationName === 'cardIn') e.target.style.animation = '';
        });

        async function syncUsers() {
            try {
                const hadMembership = Boolean(users[curUser]);
                const wasPro = currentUserIsPro();
                const r = await fetch(`${API}/users`);
                users = await r.json();
                if (hadMembership) await enforceProMembership(wasPro);
                updateProUpgradeEntry();
            } catch (e) {}
        }

        function currentUserIsPro() {
            return Boolean(users[curUser] && users[curUser].is_pro);
        }

        function updateProUpgradeEntry() {
            const entry = document.querySelector('.pro-upgrade-entry');
            if (entry) entry.hidden = currentUserIsPro();
        }

        function proBadge(user) {
            return user && user.is_pro ? '<span class="pro-user-badge" title="屿你 Pro">PRO</span>' : '';
        }

        function openProMediaDb() {
            return new Promise((resolve, reject) => {
                const request = indexedDB.open('yuni-social-pro-media', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('media');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        }

        async function proMediaGet(key) {
            const database = await openProMediaDb();
            return new Promise((resolve, reject) => {
                const request = database.transaction('media').objectStore('media').get(key);
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => reject(request.error);
            }).finally(() => database.close());
        }

        async function proMediaSet(key, value) {
            const database = await openProMediaDb();
            return new Promise((resolve, reject) => {
                const request = database.transaction('media', 'readwrite').objectStore('media').put(value, key);
                request.onsuccess = () => resolve();
                request.onerror = () => reject(request.error);
            }).finally(() => database.close());
        }

        function revokeProMediaUrl(key) {
            if (proLocalMediaUrls[key]) URL.revokeObjectURL(proLocalMediaUrls[key]);
            proLocalMediaUrls[key] = '';
        }

        function clearProLocalMediaEffects() {
            const hadCustomMusic = Boolean(proLocalMediaUrls.music);
            revokeProMediaUrl('background');
            revokeProMediaUrl('music');
            document.body.classList.remove('pro-local-image');
            document.documentElement.style.removeProperty('--pro-local-background');
            panelWallpaper?.restore?.();
            if (hadCustomMusic && bgMusic) {
                bgMusic.pause();
                bgMusic.src = '内置文件/mp3/1.mobile.m4a';
                bgMusic.load();
                _musicStarted = false;
                if (labState.bg_music !== false) tryPlayMusic();
            }
        }

        async function enforceProMembership(wasPro = false) {
            const isPro = currentUserIsPro();
            if (!isPro) {
                if (proLocalMediaUrls.background || proLocalMediaUrls.music || document.body.classList.contains('pro-local-image')) {
                    clearProLocalMediaEffects();
                }
                return;
            }
            if (!wasPro) await loadProLocalMedia();
        }

        async function applyProLocalMedia(key, record) {
            revokeProMediaUrl(key);
            if (!record || !record.blob || !currentUserIsPro()) return;
            const objectUrl = URL.createObjectURL(record.blob);
            proLocalMediaUrls[key] = objectUrl;
            if (key === 'music' && bgMusic) {
                bgMusic.src = objectUrl;
                if (labState.bg_music !== false) tryPlayMusic();
                return;
            }
            if (record.type && record.type.startsWith('video/') && bgVideo) {
                document.body.classList.remove('pro-local-image');
                bgVideo.src = objectUrl;
                bgVideo.style.display = '';
                bgVideo.loop = true;
                bgVideo.muted = true;
                bgVideo.play().catch(() => {});
            } else {
                document.body.classList.add('pro-local-image');
                document.documentElement.style.setProperty('--pro-local-background', `url("${objectUrl}")`);
                if (bgVideo) bgVideo.pause();
            }
        }

        async function loadProLocalMedia() {
            if (!currentUserIsPro()) return;
            try {
                await Promise.all(['background', 'music'].map(async key => {
                    const record = await proMediaGet(`${curUser}:${key}`);
                    await applyProLocalMedia(key, record);
                }));
            } catch (error) { console.warn('Pro local media unavailable', error); }
        }

        async function chooseProLocalMedia(kind, input) {
            if (!currentUserIsPro()) { toast('该功能需要屿你 Pro', 'warn'); input.value = ''; return; }
            const file = input.files && input.files[0];
            if (!file) return;
            const maxSize = kind === 'music' ? 80 * 1024 * 1024 : 300 * 1024 * 1024;
            if (file.size > maxSize) { toast(kind === 'music' ? '音乐文件需小于 80 MB' : '背景文件需小于 300 MB', 'error'); input.value = ''; return; }
            await proMediaSet(`${curUser}:${kind}`, { blob: file, name: file.name, type: file.type, savedAt: Date.now() });
            await applyProLocalMedia(kind, { blob: file, name: file.name, type: file.type });
            input.value = '';
            toast(kind === 'music' ? '本地背景音乐已应用' : '本地背景已应用', 'success');
        }
        let _moreTotal = 0;
        let _loadingMore = false;
        let _exploreRendering = false;
        async function syncPosts() {
            try {
                const r = await fetch(`${API}/recommend?uid=${curUser}&page=1&per=${PER_PAGE}`);
                const d = await r.json();
                allPosts = d.posts || [];
                currentPage = 1;
                _moreTotal = d.total || 0;
            } catch (e) {
                toast('连接服务器失败，请确认后端已启动', 'error');
            }
        }
        async function syncFriends() {
            try {
                const r = await fetch(`${API}/friends?uid=${curUser}`);
                myFriends = await r.json();
            } catch (e) {}
        }
        async function syncBlocks() {
            try {
                const r = await fetch(`${API}/block/list?uid=${curUser}`);
                myBlocks = await r.json();
            } catch (e) {}
        }
        async function syncGroups() {
            try {
                const r = await fetch(`${API}/groups?uid=${curUser}`);
                const d = await r.json();
                const groups = Array.isArray(d) ? d : (d.groups || []);
                myGroups = {};
                groups.forEach(g => { myGroups[g.id] = g; });
            } catch (e) {}
        }
        async function loadLab() {
            let settingsMigrated = false;
            try {
                const r = await fetch(`${API}/lab?uid=${curUser}`);
                labState = (await r.json()) || {};
                if (typeof labState.wallpaper !== 'boolean') {
                    labState.wallpaper = labState.wallpaper === 'false' ? false : true;
                }
            } catch (e) {
                labState = JSON.parse(localStorage.getItem(`YuNi_Lab_${curUser}`) || '{}');
                if (typeof labState.wallpaper !== 'boolean') {
                    labState.wallpaper = labState.wallpaper === 'false' ? false : true;
                }
            }
            if (labState.bg_music_v2 !== true) {
                labState.bg_music = labState.bg_music !== true;
                labState.bg_music_v2 = true;
                settingsMigrated = true;
            }
            if (typeof labState.read_receipt !== 'boolean') {
                labState.read_receipt = localStorage.getItem('YuNi_Set_read_receipt') !== 'false';
                settingsMigrated = true;
            }
            localStorage.setItem('YuNi_Set_read_receipt', labState.read_receipt ? 'true' : 'false');
            localStorage.setItem('YuNi_MusicEnabled', labState.bg_music === false ? '0' : '1');
            applyLab();
            if (settingsMigrated) saveLab();
        }
        async function saveLab() {
            localStorage.setItem(`YuNi_Lab_${curUser}`, JSON.stringify(labState));
            try {
                await fetch(`${API}/lab`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        uid: curUser,
                        settings: labState
                    })
                });
            } catch (e) {}
        }

        // ── Init UI ───────────────────────────────────────────────────────
        function initUI() {
            const me = users[curUser] || {};
            const av = fixImgUrl(me.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${curUser}`;
            document.getElementById('top-av').style.backgroundImage = `url(${av})`;
            const sbIcon = document.getElementById('sb-av-icon');
            if (sbIcon) sbIcon.style.backgroundImage = `url(${av})`;
            document.getElementById('p-av').style.backgroundImage = `url(${av})`;
            document.getElementById('p-nick').textContent = me.nickname || curUser;
            document.getElementById('p-uid').textContent = `数字 ID: ${publicUserId(curUser)}`;
            document.getElementById('p-bio').textContent = me.bio || '还没有签名';
            document.getElementById('edit-nick').value = me.nickname || curUser;
            document.getElementById('edit-bio').value = me.bio || '';
            dndOn = !!me.dnd;
            updateDNDUI();
            // Welcome sound
            if (getSetting('welcome_sound') === 'true') {
                try {
                    const s = new Audio('data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACAf39/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B/f3+Af39/gH9/f4B');
                    s.volume = 0.3;
                    s.play().catch(() => {});
                } catch (e) {}
            }
            // Desktop notification permission pre-request
            if (getSetting('desktop_notify') === 'true' && 'Notification' in window && Notification.permission === 'default') {
                Notification.requestPermission();
            }
        }

        // ── View Router ───────────────────────────────────────────────────
        const VIEW_TITLES = {
            explore: '为你推荐',
            chat: '消息',
            profile: '我的岛屿',
            leaderboard: '排行榜',
            settings: '设置'
        };

        function jumpToPost(pid, cid) {
            const post = allPosts.find(p => p.id === pid);
            const alreadyOnExplore = document.getElementById('v-explore').classList.contains('active');

            if (alreadyOnExplore) {
                scrollToPostEl(pid, cid);
                return;
            }
            // Switch to explore view
            const viewEl = document.getElementById('v-explore');
            document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
            viewEl.classList.add('active');
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            const navEl = document.querySelector('[data-view=explore]');
            if (navEl) navEl.classList.add('active');
            const titleEl = document.getElementById('v-title');
            if (titleEl) titleEl.textContent = '探索动态';
            const apkDownload = document.getElementById('apk-download');
            if (apkDownload) apkDownload.hidden = false;
            const desktopDownload = document.getElementById('desktop-download');
            if (desktopDownload) desktopDownload.hidden = false;
            document.getElementById('explore-grid').innerHTML = '';

            if (post) {
                // Post in memory, render immediately then scroll
                allPosts = [post, ...allPosts.filter(p => p.id !== pid)];
                renderExplore();
                setTimeout(() => scrollToPostEl(pid, cid), 200);
            } else {
                // Fetch from server then scroll
                syncPosts().then(() => {
                    renderExplore();
                    setTimeout(() => scrollToPostEl(pid, cid), 200);
                });
            }
        }

        function scrollToPostEl(pid, cid) {
            const el = document.querySelector('[data-pid="' + pid + '"]');
            if (!el) return;
            el.scrollIntoView({
                behavior: 'smooth'
            });
            el.style.outline = '4px solid var(--accent)';
            setTimeout(() => el.style.outline = '', 2000);
            if (cid) {
                // Open comments and load first, then scroll to specific comment
                setTimeout(() => {
                    toggleComments(pid, true);
                    // Wait for comment DOM to render
                    const waitForCmt = (retries) => {
                        const cmt = document.getElementById('cmt-' + cid);
                        if (cmt) {
                            cmt.scrollIntoView({
                                behavior: 'smooth',
                                block: 'center'
                            });
                            cmt.style.background = 'rgba(0,122,255,0.10)';
                            cmt.style.borderRadius = '12px';
                            setTimeout(() => cmt.style.background = '', 2500);
                        } else if (retries > 0) {
                            setTimeout(() => waitForCmt(retries - 1), 150);
                        }
                    };
                    waitForCmt(10);
                }, 300);
            }
        }

        function goView(vid, el) {
            const viewEl = document.getElementById('v-' + vid);
            const alreadyActive = viewEl && viewEl.classList.contains('active');

            closeSearch();
            const apkDownload = document.getElementById('apk-download');
            if (apkDownload) apkDownload.hidden = vid !== 'explore';
            const desktopDownload = document.getElementById('desktop-download');
            if (desktopDownload) desktopDownload.hidden = vid !== 'explore';

            if (vid !== 'chat' && window.chatITV) {
                clearInterval(window.chatITV);
                window.chatITV = null;
            }
            document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
            el.classList.add('active');
            if (window.matchMedia('(max-width: 768px)').matches) {
                el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            }

            if (!alreadyActive) {
                document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
                viewEl.classList.add('active');

                const titleEl = document.getElementById('v-title');
                titleEl.classList.add('blurring');
                setTimeout(() => {
                    titleEl.textContent = VIEW_TITLES[vid];
                    titleEl.classList.remove('blurring');
                }, 260);
            }

            if (vid === 'explore') {
                if (!allPosts.length) {
                    document.getElementById('explore-grid').innerHTML = '';
                    syncPosts().then(renderExplore);
                } else if (!alreadyActive) {
                    renderExplore();
                }
            }
            if (vid === 'chat') {
                const chatContainer = document.querySelector('.chat-container');
                if (chatContainer) {
                    chatContainer.classList.remove('hub-open');
                    chatContainer.classList.remove('view-enter');
                    void chatContainer.offsetWidth;
                    chatContainer.classList.add('view-enter');
                }
                loadConversations();
            }
            if (vid === 'profile' && !alreadyActive) {
                renderProfile();
            }
            if (vid === 'leaderboard' && !alreadyActive) {
                loadLeaderboard();
                const createBtn = document.getElementById('lb-create-btn');
                if (createBtn) createBtn.style.display = isAdmin ? 'inline-block' : 'none';
                // Auto-refresh every minute, skip innerHTML rebuild if data unchanged
                if (window.lbInterval) clearInterval(window.lbInterval);
                window.lbInterval = setInterval(() => {
                    const body = document.getElementById('lb-body');
                    if (!body) return;
                    fetch(`${API}/leaderboard`).then(r => r.json()).then(lbs => {
                        const hot = lbs.find(l => l.id === 'hot') || lbs[0];
                        if (!hot) return;
                        const h = (hot.entries || []).slice(0, 10).map(e => e.uid + '_' + e.score).join('|');
                        if (body.dataset.hash === h) return;
                        body.dataset.hash = h;
                        renderLbEntries(hot);
                    }).catch(() => {});
                }, 60000);
            } else {
                if (window.lbInterval) {
                    clearInterval(window.lbInterval);
                    window.lbInterval = null;
                }
            }
            if (vid === 'settings') {
                const container = document.getElementById('settings-content');
                if (container) container.innerHTML = '';
                const tab = document.querySelector('.settings-tab[data-section="account"]');
                requestAnimationFrame(() => {
                    switchSettingsTab('account', tab);
                });
            }
        }

        // -- Unified stream: SSE realtime + WebSocket fallback + polling backup ------
        let _sseSrc = null;
        let _fallbackPoll = null;
        let _recommendRefreshTimer = null;
        let _recommendRefreshBusy = false;

        function queueRecommendationRefresh(delay = 450) {
            clearTimeout(_recommendRefreshTimer);
            _recommendRefreshTimer = setTimeout(refreshRecommendationFeed, delay);
        }

        async function refreshRecommendationFeed() {
            if (_recommendRefreshBusy) return;
            if ([...document.querySelectorAll('.card-video')].some(video => !video.paused && !video.ended)) {
                queueRecommendationRefresh(1200);
                return;
            }
            _recommendRefreshBusy = true;
            try {
                const response = await fetch(`${API}/recommend?uid=${encodeURIComponent(curUser)}&page=1&per=${PER_PAGE}&_=${Date.now()}`, { cache: 'no-store' });
                const data = await response.json();
                if (!response.ok || data.status !== 'success') return;
                allPosts = data.posts || [];
                currentPage = 1;
                _moreTotal = data.total || 0;
                if (document.getElementById('v-explore')?.classList.contains('active')) renderExplore();
            } catch (_) {
            } finally {
                _recommendRefreshBusy = false;
            }
        }

        function initPushStream() {
            // PythonAnywhere free tier: SSE/WS not supported, go straight to polling
            var isPA = window.location.hostname.indexOf('pythonanywhere') >= 0 || window.location.hostname.indexOf('eu.pythonanywhere') >= 0;
            if (window.location.protocol === 'file:' || isPA) {
                beatHeart();
                _fallbackPoll = setInterval(beatHeart, 15000);
                return;
            }
            const token = localStorage.getItem('authToken') || '';
            const streamUrl = API + '/stream?token=' + encodeURIComponent(token);
            try {
                _sseSrc = new EventSource(streamUrl);
                _sseSrc.addEventListener('connected', function(e) {
                    console.log('[SSE] 已连接推流');
                });
                _sseSrc.addEventListener('new_msg', function(e) {
                    try {
                        const d = JSON.parse(e.data);
                        if (typeof Chat !== 'undefined' && Chat.receive) Chat.receive(d);
                    } catch (ex) {}
                });
                _sseSrc.addEventListener('gmsg', function(e) {
                    try {
                        const d = JSON.parse(e.data);
                        handleRealtimeGroupMessage(d);
                    } catch (ex) {}
                });
                _sseSrc.addEventListener('notification', function(e) {
                    try {
                        handleRealtimeNotification(JSON.parse(e.data));
                        beatHeart();
                    } catch (ex) {}
                });
                _sseSrc.addEventListener('new_post', function(e) {
                    try { receiveRealtimePost(JSON.parse(e.data)); } catch (ex) {}
                });
                _sseSrc.addEventListener('post_updated', function(e) {
                    try { receiveRealtimePostUpdate(JSON.parse(e.data)); } catch (ex) {}
                });
                _sseSrc.addEventListener('social_state', function(e) {
                    try { handleSocialState(JSON.parse(e.data)); } catch (ex) {}
                });
                _sseSrc.addEventListener('badge', function(e) {
                    try {
                        const d = JSON.parse(e.data);
                        updateMessageBadges(d);
                    } catch (ex) {}
                });
                _sseSrc.addEventListener('ping', function() {});
                _sseSrc.onerror = function() {
                    console.warn('[SSE] 断连，降级 WebSocket / 轮询');
                    _sseSrc.close();
                    _sseSrc = null;
                    initWSWithPollingFallback();
                };
            } catch (e) {
                console.warn('[SSE] 不支持，降级 WebSocket / 轮询');
                initWSWithPollingFallback();
            }
        }

        function initWSWithPollingFallback() {
            if (typeof io !== 'undefined') {
                const wsUrl = API.endsWith('/api') ? API.slice(0, -4) : API;
                _sock = io(wsUrl, { transports: ['websocket', 'polling'], reconnection: true, reconnectionDelay: 3000 });
                _sock.on('connect', function() { _sock.emit('join', { uid: curUser }); });
                _sock.on('new_message', function(entry) {
                    try { if (typeof Chat !== 'undefined' && Chat.receive) Chat.receive(entry); } catch (e) {}
                    beatHeart();
                });
                _sock.on('badge_update', updateMessageBadges);
                _sock.on('new_notification', function(notification) {
                    handleRealtimeNotification(notification);
                    beatHeart();
                });
                _sock.on('new_post', receiveRealtimePost);
                _sock.on('post_updated', receiveRealtimePostUpdate);
                _sock.on('social_state', handleSocialState);
                _sock.on('group_message', handleRealtimeGroupMessage);
                _sock.on('disconnect', function() { console.log('[WS] 断开'); });
                _sock.on('connect_error', function() { console.warn('[WS] 失败，启用轮询'); startPollingFallback(); });
                _sock.on('error', function() { startPollingFallback(); });
            } else {
                startPollingFallback();
            }
        }

        function startPollingFallback() {
            if (_fallbackPoll) return;
            beatHeart();
            _fallbackPoll = setInterval(function() {
                beatHeart();
                pollNewPosts();
                refreshFriendState();
            }, 15000);
        }

        async function pollNewPosts() {
            try {
                const response = await fetch(`${API}/recommend?uid=${encodeURIComponent(curUser)}&page=1&per=${PER_PAGE}&_=${Date.now()}`, { cache: 'no-store' });
                const data = await response.json();
                let foundNewRecommendation = false;
                (data.posts || []).forEach(post => {
                    if (allPosts.some(item => item.id === post.id)) receiveRealtimePostUpdate(post);
                    else foundNewRecommendation = true;
                });
                if (foundNewRecommendation) queueRecommendationRefresh(0);
            } catch (error) {}
        }

        function receiveRealtimePost(post) {
            if (!post || !post.id || allPosts.some(item => item.id === post.id)) return;
            // New posts go through recommendation for placement, avoiding time-insert reorder jumps.
            queueRecommendationRefresh();
        }

        function receiveRealtimePostUpdate(post) {
            if (!post?.id) return;
            const index = allPosts.findIndex(item => item.id === post.id);
            if (index < 0) {
                receiveRealtimePost(post);
                return;
            }
            allPosts[index] = post;
            const card = document.querySelector(`.post-card[data-pid="${post.id}"]`);
            if (!card) return;
            const buttons = card.querySelectorAll('.card-actions .action-btn');
            paintInteractionButton(buttons[0], 'likes', (post.likes || []).includes(curUser), (post.likes || []).length);
            paintInteractionButton(buttons[1], 'stars', (post.stars || []).includes(curUser), (post.stars || []).length);
            const commentCount = buttons[2]?.querySelector('.action-count');
            if (commentCount) commentCount.textContent = (post.comments || []).length;
            const comments = document.getElementById(`cs-${post.id}`);
            if (comments?.classList.contains('open')) renderComments(post.id, post.comments || []);
        }

        let _socialRefreshBusy = false;
        async function refreshSocialState() {
            if (_socialRefreshBusy || document.hidden) return;
            _socialRefreshBusy = true;
            try {
                await Promise.all([pollNewPosts(), refreshFriendState(), beatHeart()]);
            } finally {
                _socialRefreshBusy = false;
            }
        }

        async function refreshFriendState() {
            const before = JSON.stringify(myFriends || {});
            await syncFriends();
            if (before === JSON.stringify(myFriends || {})) return false;
            await syncUsers();
            if (typeof Chat !== 'undefined' && Chat.loadContacts) await Chat.loadContacts();
            const requestsOpen = document.getElementById('v-chat')?.classList.contains('active') && activeMessageHub === 'requests';
            if (requestsOpen) await renderFriendRequests(false);
            return true;
        }

        function handleSocialState(data) {
            if (data?.scope === 'friends') refreshFriendState();
        }

        function handleRealtimeGroupMessage(message) {
            if (!message?.gid) return;
            if (message.gid === activeGroupId && typeof Chat !== 'undefined') {
                Chat.receiveGroup(message);
                return;
            }
            if (typeof Chat !== 'undefined') Chat.updateGroupConversation(message);
            const muted = (users[curUser] || {}).muted_groups || [];
            if (!muted.includes(message.gid) && getSetting('group_notify') !== 'false') {
                showGroupNotifPopup(message);
            }
        }

        function handleRealtimeNotification(notification) {
            if (!notification || ['message', 'group_message'].includes(notification.type)) return;
            if (notification.type === 'follow') {
                refreshFriendState();
                beatHeart();
                return;
            }
            const interactionTypes = ['like', 'comment', 'reply', 'mention'];
            if (!interactionTypes.includes(notification.type)) return;
            if (getSetting('interact_notify') === 'false') return;
            if (notification.type === 'mention' && getSetting('mention_notify') === 'false') return;
            showInteractionNotifPopup(notification);
            renderInteractions();
        }

        // ── Heart Beat ────────────────────────────────────────────────
        async function beatHeart() {
            try {
                const r = await fetch(`${API}/heartbeat?uid=${curUser}&show_online=${labState.show_online ? 1 : 0}`);
                const d = await r.json();
                if (d.membership && users[curUser]) {
                    const wasPro = currentUserIsPro();
                    Object.assign(users[curUser], d.membership);
                    await enforceProMembership(wasPro);
                    updateProUpgradeEntry();
                }
                updateMessageBadges(d);
            } catch (e) {}
        }

        function updateMessageBadges(data = {}) {
            const messageCount = Number(data.msgs || 0);
            const friendCount = Number(data.friends || 0);
            const notificationCount = Number(data.notifs || 0);
            const interactionCount = Number(data.interactions ?? notificationCount);
            setBadge('b-msg', messageCount + friendCount + interactionCount);
            setBadge('b-interact', interactionCount);
            setBadge('fr-pending-count', friendCount);
        }

        function setBadge(id, n) {
            const el = document.getElementById(id);
            if (!el) return;
            if (n > 0) {
                el.textContent = n > 99 ? '99+' : n;
                el.classList.add('show');
            } else {
                el.classList.remove('show');
            }
        }

        // ── EXPLORE FEED ──────────────────────────────────────────────────
        function renderExplore() {
            if (_exploreRendering) return;
            _exploreRendering = true;
            const pinnedAnnouncements = allPosts.filter(p => p.pinned && p.announcement).sort((a, b) => (b.time || 0) - (a.time || 0));
            const pinnedPosts = allPosts.filter(p => p.pinned && !p.announcement).sort((a, b) => (b.time || 0) - (a.time || 0));
            const regularPosts = allPosts.filter(p => !p.pinned);
            // /recommend already does personalized streaming; normal posts keep server order.
            allPosts = pinnedAnnouncements.concat(pinnedPosts, regularPosts);
            const grid = document.getElementById('explore-grid');
            grid.innerHTML = '';
            if (!allPosts.length) {
                grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><span class="es-icon">—</span><p>还没有回响，来发第一条吧！</p></div>`;
                _exploreRendering = false;
                return;
            }
            allPosts.forEach((p, i) => {
                const card = buildPostCard(p);
                card.style.animationDelay = `${i * 0.06}s`;
                grid.appendChild(card);
            });
            setupPreload();
            _exploreRendering = false;
        }

        async function loadMore() {
            if (_loadingMore) return;
            if (currentPage * PER_PAGE >= _moreTotal) return;
            _loadingMore = true;
            currentPage++;
            try {
                const r = await fetch(`${API}/recommend?uid=${curUser}&page=${currentPage}&per=${PER_PAGE}`);
                const d = await r.json();
                const more = d.posts || [];
                more.forEach((p, i) => {
                    const card = buildPostCard(p);
                    card.style.animationDelay = `${i * 0.06}s`;
                    document.getElementById('explore-grid').appendChild(card);
                });
                allPosts = allPosts.concat(more);
                _moreTotal = d.total || 0;
                // keep sentinel at end so observer fires next time
                const sentinel = document.getElementById('preload-sentinel');
                if (sentinel) document.getElementById('explore-grid').appendChild(sentinel);
            } catch (e) { /* silent */ }
            _loadingMore = false;
        }

        // Preload: auto-load next page near bottom
        let _preloadObs = null;

        function setupPreload() {
            if (_preloadObs) _preloadObs.disconnect();
            const sentinel = document.createElement('div');
            sentinel.id = 'preload-sentinel';
            sentinel.style.cssText = 'height:1px;';
            const grid = document.getElementById('explore-grid');
            if (!grid) return;
            grid.appendChild(sentinel);
            _preloadObs = new IntersectionObserver((entries) => {
                if (entries[0].isIntersecting) loadMore();
            }, {
                rootMargin: '600px'
            });
            _preloadObs.observe(sentinel);
        }

        function getPostImages(post) {
            if (Array.isArray(post?.images) && post.images.length) {
                return post.images.filter(item => typeof item === 'string' && item.trim()).slice(0, MAX_POST_IMAGES);
            }
            return post?.image && String(post.image).trim() ? [post.image] : [];
        }

        function renderPostImages(images) {
            if (!images.length) return '';
            return `<div class="card-image-grid images-${images.length}">${images.map((url, index) => `
                <div class="card-img-wrap">
                    <img src="${fixImgUrl(url)}" class="card-img deferred-image" alt="帖子图片 ${index + 1}" onclick="openLightbox(this.src)" onload="this.classList.add('is-loaded')" onerror="this.parentElement.remove()" loading="lazy" decoding="async">
                </div>`).join('')}</div>`;
        }

        function formatVideoDuration(seconds) {
            const value = Number(seconds);
            if (!Number.isFinite(value) || value <= 0) return '读取时长';
            const total = Math.round(value);
            return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
        }

        function cachedVideoDuration(url) {
            try {
                const cache = JSON.parse(sessionStorage.getItem('YuNi_VideoDurationCache') || '{}');
                const item = cache[url];
                return item && (Date.now() - item.at) < 7 * 86400000 ? Number(item.seconds) : 0;
            } catch (_) { return 0; }
        }

        function cacheVideoDuration(url, seconds) {
            if (!url || !Number.isFinite(seconds) || seconds <= 0) return;
            try {
                const cache = JSON.parse(sessionStorage.getItem('YuNi_VideoDurationCache') || '{}');
                cache[url] = { seconds, at: Date.now() };
                const entries = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, 80);
                sessionStorage.setItem('YuNi_VideoDurationCache', JSON.stringify(Object.fromEntries(entries)));
            } catch (_) {}
        }

        const postVideoObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                const video = entry.target;
                if (entry.isIntersecting) {
                    if (!video.src && video.dataset.videoUrl) {
                        video.preload = 'auto';
                        video.src = video.dataset.videoUrl;
                        video.load();
                    }
                } else if (!video.paused) {
                    video.pause();
                }
            });
        }, { rootMargin: '900px 0px', threshold: 0.01 });

        let resumeWallpaperAfterPostVideo = false;

        function suspendWallpaperForPostVideo() {
            if (!bgVideo || bgVideo.paused) return;
            resumeWallpaperAfterPostVideo = true;
            bgVideo.pause();
        }

        function restoreWallpaperAfterPostVideo() {
            if (!resumeWallpaperAfterPostVideo) return;
            if ([...document.querySelectorAll('.card-video')].some(video => !video.paused && !video.ended)) return;
            resumeWallpaperAfterPostVideo = false;
            const wallpaperOn = labState.wallpaper === true || labState.wallpaper === 'true';
            if (wallpaperOn && bgVideo?.src) bgVideo.play().catch(() => {});
        }

        // The cached metadata keeps old posts useful while the browser obtains a fresh duration.
        function renderPostVideo(post) {
            if (!post || !post.video) return '';
            const url = fixImgUrl(post.video);
            const duration = Number(post.video_duration) || cachedVideoDuration(url);
            return `<div class="card-video-wrap"><video class="card-video" controls playsinline preload="none" data-video-url="${url}"></video></div><div class="card-video-meta"><span class="card-video-label">视频</span><time class="card-video-duration" data-video-duration="${url}">${formatVideoDuration(duration)}</time></div>`;
        }

        function buildPostCard(p) {
            const author = users[p.author] || {};
            const av = fixImgUrl(author.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.author}`;
            const nick = author.nickname || p.author;
            const isMe = p.author === curUser;
            const liked = (p.likes || []).includes(curUser);
            const starred = (p.stars || []).includes(curUser);
            const timeStr = fmtTime(p.time);
            const postImages = getPostImages(p);

            const card = document.createElement('div');
            card.className = `post-card${p.video ? ' has-video' : ''}${p.pinned ? ' pinned-post' : ''}${p.announcement ? ' announcement-post' : ''}`;
            card.dataset.pid = p.id;

            card.innerHTML = `
    <div class="card-head">
      <div class="card-av" style="background-image:url(${av})"
        onclick="showUserProfile('${p.author}')"></div>
      <div class="card-author-meta">
        <div class="card-author-line"><div class="card-name">${esc(nick)}${proBadge(author)}</div>${p.pinned ? `<span class="pinned-label">${p.announcement ? '置顶公告' : '置顶'}</span>` : ''}</div>
        <div class="card-time">${timeStr}${labState.ip_show ? ' · IP属地：' + getIPRegion(p.author) : ''}</div>
      </div>
    </div>
    ${p.announcement_title ? `<div class="announcement-title">${esc(p.announcement_title)}</div>` : ''}
    ${p.content ? `<div class="card-text">${esc(publicText(p.content))}</div>` : ''}
    ${renderPostImages(postImages)}
    ${renderPostVideo(p)}
    <div class="card-actions">
      <button class="action-btn ${liked ? 'liked' : ''}" onclick="doInteract('${p.id}','likes',this)">
        <span class="action-icon" aria-hidden="true">${liked ? '&#9829;' : '&#9825;'}</span><span>喜欢</span> <span class="action-count">${(p.likes || []).length}</span>
      </button>
      <button class="action-btn ${starred ? 'starred' : ''}" onclick="doInteract('${p.id}','stars',this)">
        <span class="action-icon" aria-hidden="true">${starred ? '&#9733;' : '&#9734;'}</span><span>收藏</span> <span class="action-count">${(p.stars || []).length}</span>
      </button>
      <button class="action-btn" onclick="toggleComments(this,'${p.id}')">
        <span class="action-icon" aria-hidden="true">&#9671;</span><span>评论</span> <span class="action-count">${(p.comments || []).length}</span>
      </button>
      ${p.announcement ? '' : `<button class="action-btn more-menu-btn" onclick="openCtxMenu(event,'${p.id}',${isMe})">···</button>`}
    </div>
    <div class="comment-section" id="cs-${p.id}">
      <div class="comments-list" id="cl-${p.id}"></div>
      <div class="comment-input-row">
        <input class="cmt-input" placeholder="写下评论…（输入 @ 提到好友）" id="ci-${p.id}"
          onkeydown="handleCmtKey(event,'${p.id}')" oninput="handleCmtInput(event,'${p.id}')">
        <button class="cmt-send" onclick="sendComment('${p.id}')">发送</button>
      </div>
      <div class="mention-dropdown" id="cmt-dd-${p.id}" style="display:none;"></div>
    </div>`;
            const video = card.querySelector('.card-video');
            const durationNode = card.querySelector('.card-video-duration');
            const videoLabel = card.querySelector('.card-video-label');
            if (videoLabel) videoLabel.textContent = author.is_pro ? 'Pro 视频' : '视频';
            if (video && durationNode) {
                video.removeAttribute('src');
                video.preload = 'none';
                postVideoObserver.observe(video);
                video.addEventListener('play', () => {
                    card.classList.add('video-playing');
                    suspendWallpaperForPostVideo();
                    document.querySelectorAll('.card-video').forEach(other => {
                        if (other !== video && !other.paused) other.pause();
                    });
                });
                video.addEventListener('pause', () => {
                    card.classList.remove('video-playing');
                    requestAnimationFrame(restoreWallpaperAfterPostVideo);
                });
                video.addEventListener('ended', () => {
                    card.classList.remove('video-playing');
                    restoreWallpaperAfterPostVideo();
                });
                const knownDuration = Number(p.video_duration) || cachedVideoDuration(video.dataset.videoUrl);
                if (knownDuration) durationNode.textContent = formatVideoDuration(knownDuration);
                video.addEventListener('loadedmetadata', () => {
                    cacheVideoDuration(video.dataset.videoUrl, video.duration);
                    durationNode.textContent = formatVideoDuration(video.duration);
                }, { once: true });
            }
            return card;
        }

        function paintInteractionButton(btn, action, active, count) {
            if (!btn) return;
            const isLike = action === 'likes';
            btn.className = `action-btn ${active ? (isLike ? 'liked' : 'starred') : ''}`;
            btn.innerHTML = isLike
                ? `<span class="action-icon" aria-hidden="true">${active ? '&#9829;' : '&#9825;'}</span><span>喜欢</span> <span class="action-count">${count}</span>`
                : `<span class="action-icon" aria-hidden="true">${active ? '&#9733;' : '&#9734;'}</span><span>收藏</span> <span class="action-count">${count}</span>`;
        }

        function pulseInteractionButton(btn) {
            if (!btn) return;
            btn.classList.remove('interaction-pop');
            void btn.offsetWidth;
            btn.classList.add('interaction-pop');
            btn.addEventListener('animationend', () => btn.classList.remove('interaction-pop'), { once: true });
        }

        function showPostLikeBurst(card) {
            if (!card) return;
            card.querySelector('.post-like-burst')?.remove();
            const burst = document.createElement('span');
            burst.className = 'post-like-burst';
            burst.textContent = '♥';
            card.appendChild(burst);
            burst.addEventListener('animationend', () => burst.remove(), { once: true });
        }

        async function syncInteraction(pid, action, btn, post) {
            if (!btn || btn._interactionSyncing) return;
            btn._interactionSyncing = true;
            const requestedActive = btn._desiredActive;
            try {
                const r = await fetch(`${API}/interact`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pid, action, active: requestedActive })
                });
                const d = await r.json();
                if (!r.ok || d.status !== 'success') throw new Error(d.msg || '操作失败');
                const serverList = d.post[action] || [];
                post[action] = serverList;
                const serverActive = serverList.includes(curUser);
                if (btn._desiredActive === requestedActive) {
                    btn._desiredActive = serverActive;
                    paintInteractionButton(btn, action, serverActive, serverList.length);
                }
            } catch (e) {
                if (btn._desiredActive === requestedActive) {
                    const fallback = !requestedActive;
                    btn._desiredActive = fallback;
                    const list = post[action] || [];
                    if (fallback && !list.includes(curUser)) list.push(curUser);
                    if (!fallback) post[action] = list.filter(uid => uid !== curUser);
                    paintInteractionButton(btn, action, fallback, post[action].length);
                }
                toast(e.message || '操作失败', 'error');
            } finally {
                btn._interactionSyncing = false;
                if (btn._desiredActive !== requestedActive) {
                    clearTimeout(btn._interactionTimer);
                    btn._interactionTimer = setTimeout(() => syncInteraction(pid, action, btn, post), 80);
                }
            }
        }

        function doInteract(pid, action, btn) {
            if (action !== 'likes' && action !== 'stars') return;
            const post = allPosts.find(item => item.id === pid);
            if (!post) return;
            if (!btn) {
                const index = action === 'likes' ? 1 : 2;
                btn = document.querySelector(`.post-card[data-pid="${pid}"] .card-actions .action-btn:nth-child(${index})`);
            }
            if (!btn) return;
            const list = post[action] || (post[action] = []);
            const active = !(btn._desiredActive ?? list.includes(curUser));
            btn._desiredActive = active;
            if (active && !list.includes(curUser)) list.push(curUser);
            if (!active) post[action] = list.filter(uid => uid !== curUser);
            paintInteractionButton(btn, action, active, post[action].length);
            pulseInteractionButton(btn);
            clearTimeout(btn._interactionTimer);
            btn._interactionTimer = setTimeout(() => syncInteraction(pid, action, btn, post), 120);
        }

        function toggleComments(arg1, arg2) {
            // Support both calls: toggleComments(btn, pid) or toggleComments(pid, open)
            let btn, pid, forceOpen;
            if (typeof arg1 === 'string') { pid = arg1; forceOpen = arg2; btn = document.querySelector('.post-card[data-pid="' + pid + '"] .card-actions .action-btn:nth-child(3)'); }
            else { btn = arg1; pid = arg2; forceOpen = false; }
            const card = btn ? btn.closest('.post-card') : document.querySelector('.post-card[data-pid="' + pid + '"]');
            if (!card) return;
            const sec = card.querySelector('.comment-section');
            if (!sec) return;
            if (sec.classList.contains('open') && !forceOpen) {
                sec.classList.remove('open');
            } else {
                sec.classList.add('open');
                loadComments(pid, sec);
                if (!window.matchMedia('(max-width: 768px)').matches) {
                    setTimeout(() => { sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 100);
                }
            }
        }

        async function loadComments(pid, sec) {
            // Find post
            const p = allPosts.find(x => x.id === pid);
            if (!p) return;
            renderComments(pid, p.comments || [], sec);
        }

        function renderOneComment(c, pid, isReply, postAuthor) {
            const u = users[c.uid] || {};
            const av = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${c.uid}`;
            const cls = isReply ? 'comment-item comment-reply' : 'comment-item';
            const replyToName = c.reply_uid ? (users[c.reply_uid] || {}).nickname || c.reply_uid : '';
            const replyHint = replyToName ? ` <span style="color:var(--accent);font-size:11px;">回复 @${esc(replyToName)}</span>` : '';
            const safeUid = (c.uid || '').replace(/'/g, "'");
            // Post author, comment author, admin can delete comments
            const canDel = c.uid === curUser || curUser === postAuthor || isAdmin;
            const delItem = canDel ? `<div class="ctx-item red" onclick="event.stopPropagation();delComment('${pid}','${c.id}');closeCmtMenu('${c.id}')"> 删除</div>` : '';
            const commentLikes = Array.isArray(c.likes) ? c.likes : [];
            const liked = commentLikes.includes(curUser);
            return `<div class="${cls}" id="cmt-${c.id}">
	      <div class="cmt-av" style="background-image:url(${av});cursor:pointer" onclick="showUserProfile('${safeUid}')"></div>
	      <div class="cmt-bubble">
	        <div class="cmt-name">${esc(u.nickname || '用户')}${replyHint}</div>
	        <div class="cmt-text">${esc(publicText(c.text))}</div>
        <button class="cmt-like-btn${liked ? ' liked' : ''}" type="button" onclick="event.stopPropagation();toggleCommentLike('${pid}','${c.id}',this)" aria-pressed="${liked}"><span class="cmt-like-icon">♥</span><span class="cmt-like-label">点赞</span><span class="cmt-like-count">${commentLikes.length || 0}</span></button>
	      </div>
	      <div class="cmt-menu-wrap">
		        <button class="cmt-dot-btn" onclick="event.stopPropagation();toggleCmtMenu('${c.id}')" title="更多">···</button>
		        <div class="cmt-dropdown" id="cmd-${c.id}">
		          <div class="ctx-item" onclick="event.stopPropagation();showReplyInput('${pid}','${c.id}','${safeUid}');closeCmtMenu('${c.id}')"> 回复</div>
		          ${c.uid === curUser ? '' : `<div class="ctx-item" onclick="event.stopPropagation();reportComment('${pid}','${c.id}');closeCmtMenu('${c.id}')"> 举报</div>`}
		          ${delItem}
		        </div>
		      </div>

	    </div>`;
        }

        function renderComments(pid, comments, sec) {
            const list = sec ? sec.querySelector('.comments-list') : document.getElementById(`cl-${pid}`);
            if (!list) return;
            const post = allPosts.find(p => p.id === pid);
            const postAuthor = post ? post.author : '';
            if (!comments || !comments.length) {
                list.innerHTML = '<div style="font-size:13px;color:var(--text-3);padding:4px 0;">还没有评论，来第一个吧</div>';
                return;
            }
            // Separate top-level comments and child replies
            const topLevel = comments.filter(c => !c.reply_to);
            const replies = comments.filter(c => c.reply_to);
            // Apply comment sort setting
            const csort = getSetting('comment_sort');
            if (csort === 'oldest') topLevel.sort((a, b) => (a.time || 0) - (b.time || 0));
            else if (csort === 'popular' || csort === 'likes') topLevel.sort((a, b) => (Array.isArray(b.likes) ? b.likes.length : Number(b.likes) || 0) - (Array.isArray(a.likes) ? a.likes.length : Number(a.likes) || 0));
            else topLevel.sort((a, b) => (b.time || 0) - (a.time || 0)); // newest default
            let html = '';
            topLevel.forEach(c => {
                html += renderOneComment(c, pid, false, postAuthor);
                // Render all child replies of this comment
                const childReplies = replies.filter(r => r.reply_to === c.id);
                childReplies.forEach(r => { html += renderOneComment(r, pid, true, postAuthor); });
            });
            list.innerHTML = html;
        }
        async function delComment(pid, cid) {
            if (!confirm('确定删除这条评论？')) return;
            // Close comment menu first
            // Request backend first; on success animate DOM removal; on failure no UI change
            try {
                const r = await fetch(`${API}/admin/delete-comment`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ post_id: pid, comment_id: cid })
                });
                const d = await r.json();
                if (r.ok) {
                    // Close menu, update local data
                    const dd = document.getElementById('cmd-' + cid);
                    if (dd) closeCommentDropdown(dd);
                    const p = allPosts.find(x => x.id === pid);
                    if (p) {
                        p.comments = (p.comments || []).filter(c => c.id !== cid && c.reply_to !== cid);
                    }
                    // Play CSS fade+shrink animation, remove DOM after
                    const el = document.getElementById('cmt-' + cid);
                    if (el) {
                        el.style.maxHeight = el.offsetHeight + 'px';
                        el.classList.add('deleting');
                        el.addEventListener('transitionend', function() { el.remove(); }, { once: true });
                    }
                    toast('评论已删除', 'success');
                } else {
                    toast(d.msg || '删除失败', 'error');
                }
            } catch(e) {
                toast('删除失败', 'error');
            }
        }

        let _openCmtMenu = null;
        function closeCommentDropdown(dd) {
            if (!dd) return;
            clearTimeout(dd._closingTimer);
            dd.classList.remove('open');
            const item = dd.closest('.comment-item') || dd._commentItem;
            dd.classList.add('closing');
            dd._closingTimer = setTimeout(() => {
                dd.classList.remove('closing');
                dd.style.position = '';
                dd.style.top = '';
                dd.style.right = '';
                dd.style.left = '';
                dd.style.zIndex = '';
                if (item) item.classList.remove('menu-open');
                if (dd._menuHome && dd.parentElement !== dd._menuHome) dd._menuHome.appendChild(dd);
                dd._commentItem = null;
            }, 220);
            if (_openCmtMenu === dd) _openCmtMenu = null;
        }

        function toggleCmtMenu(cid) {
            const dd = document.getElementById('cmd-' + cid);
            if (!dd) return;
            if (dd.classList.contains('open')) { closeCommentDropdown(dd); return; }
            if (_openCmtMenu) closeCommentDropdown(_openCmtMenu);
            clearTimeout(dd._closingTimer);
            dd.classList.remove('closing');
            const item = document.getElementById('cmt-' + cid);
            if (item) {
                dd._menuHome = dd.parentElement;
                dd._commentItem = item;
                item.classList.add('menu-open');
                item.appendChild(dd);
            }
            void dd.offsetWidth;
            requestAnimationFrame(() => dd.classList.add('open'));
            _openCmtMenu = dd;
            setTimeout(() => {
                const h = (e) => {
                    if (!dd.contains(e.target)) { closeCommentDropdown(dd); document.removeEventListener('click', h); }
                };
                document.addEventListener('click', h);
            }, 10);
        }
        function closeCmtMenu(cid) {
            const dd = document.getElementById('cmd-' + cid);
            if (dd) closeCommentDropdown(dd);
        }

        async function toggleCommentLike(pid, cid, btn) {
            if (!btn || btn.dataset.busy === '1') return;
            const post = allPosts.find(item => item.id === pid);
            const comment = post && (post.comments || []).find(item => item.id === cid);
            if (!comment) return;
            if (!Array.isArray(comment.likes)) comment.likes = [];
            const wasLiked = comment.likes.includes(curUser);
            const nextLiked = !wasLiked;
            const before = [...comment.likes];
            comment.likes = nextLiked
                ? [...new Set([...comment.likes, curUser])]
                : comment.likes.filter(uid => uid !== curUser);
            btn.dataset.busy = '1';
            btn.classList.toggle('liked', nextLiked);
            btn.classList.remove('popping');
            void btn.offsetWidth;
            btn.classList.add('popping');
            btn.setAttribute('aria-pressed', String(nextLiked));
            const count = btn.querySelector('.cmt-like-count');
            if (count) count.textContent = comment.likes.length;
            try {
                const r = await fetch(`${API}/interact`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pid, action: 'comment_like', comment_id: cid, active: nextLiked })
                });
                const d = await r.json();
                if (!r.ok || d.status !== 'success') throw new Error(d.msg || '操作失败');
                const serverComment = (d.post.comments || []).find(item => item.id === cid);
                if (serverComment) comment.likes = Array.isArray(serverComment.likes) ? serverComment.likes : [];
            } catch (error) {
                comment.likes = before;
                btn.classList.toggle('liked', wasLiked);
                btn.setAttribute('aria-pressed', String(wasLiked));
                if (count) count.textContent = before.length;
                toast(error.message || '操作失败', 'error');
            } finally {
                btn.dataset.busy = '0';
                btn.addEventListener('animationend', () => btn.classList.remove('popping'), { once: true });
            }
        }

        async function reportComment(pid, cid) {
            try {
                const r = await fetch(`${API}/admin/reports`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: 'comment', target_id: cid, post_id: pid })
                });
                if (r.ok) {
                    const item = document.getElementById('cmt-' + cid);
                    if (item) {
                        item.classList.remove('report-confirmed');
                        void item.offsetWidth;
                        item.classList.add('report-confirmed');
                    }
                    toast('举报已提交，管理员将尽快处理 ');
                }
                else { const d = await r.json(); toast(d.msg || '举报失败', 'error'); }
            } catch(e) { toast('举报失败', 'error'); }
        }

        async function sendComment(pid, replyToId, replyToUid, textOverride) {
            // Prefer _replyCtx
            var ctxReplyToId = replyToId;
            var ctxReplyToUid = replyToUid;
            if (!ctxReplyToId && _replyCtx && _replyCtx.pid === pid) {
                ctxReplyToId = _replyCtx.replyToId;
                ctxReplyToUid = _replyCtx.replyToUid;
            }
            const input = document.getElementById('ci-' + pid);
            const text = textOverride || (input ? input.value : '').trim();
            if (!text) return;
            if (input && input.dataset.sending === '1') return;
            if (input) input.dataset.sending = '1';
            const clientId = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
            if (input) input.value = '';
            clearReplyCtx(pid);
            const post = allPosts.find(x => x.id === pid);
            const optimistic = {
                id: clientId, client_id: clientId, uid: curUser, text,
                time: Date.now() / 1000, likes: [], pending: true
            };
            if (ctxReplyToId) { optimistic.reply_to = ctxReplyToId; optimistic.reply_uid = ctxReplyToUid; }
            if (post) post.comments = [...(post.comments || []), optimistic];
            const list = document.getElementById(`cl-${pid}`);
            if (list) {
                const empty = list.querySelector('[style*="text-3"]');
                if (empty) empty.remove();
                const holder = document.createElement('div');
                holder.innerHTML = renderOneComment(optimistic, pid, !!ctxReplyToId, post ? post.author : '');
                const el = holder.firstElementChild;
                if (el) { el.classList.add('comment-enter', 'is-pending'); list.appendChild(el); }
            }
            try {
                const body = { pid, uid: curUser, action: 'comment', text, client_id: clientId };
                if (ctxReplyToId) { body.reply_to = ctxReplyToId; body.reply_uid = ctxReplyToUid; }
                const r = await fetch(`${API}/interact`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const d = await r.json();
                if (d.status === 'success') {
                    const p = allPosts.find(x => x.id === pid);
                    if (p) {
                        p.comments = d.post.comments;
                        // Incrementally append new comment, no full renderComments redraw
                        const newCmt = d.comment || d.post.comments.find(c => c.client_id === clientId);
                        if (newCmt) {
                            const pendingEl = document.getElementById(`cmt-${clientId}`);
                            if (pendingEl) {
                                pendingEl.id = 'cmt-' + newCmt.id;
                                pendingEl.classList.remove('is-pending');
                            } else if (list && !document.getElementById(`cmt-${newCmt.id}`)) {
                                // Remove "no comments yet" placeholder
                                const empty = list.querySelector('[style*="text-3"]');
                                if (empty) empty.remove();
                                const container = document.createElement('div');
                                container.id = 'cmt-' + newCmt.id;
                                container.innerHTML = renderOneComment(newCmt, pid, !!ctxReplyToId, p.author);
                                const el = container.firstElementChild;
                                if (el) {
                                    el.classList.add(ctxReplyToId ? 'comment-enter-reply' : 'comment-enter');
                                    list.appendChild(el);
                                    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                }
                            }
                        }
                    }
                    // Clear reply context
                    if (ctxReplyToId) {
                        clearReplyCtx(pid);
                    }
                    // update count
                    const card = document.querySelector(`.post-card[data-pid="${pid}"]`);
                    if (card) {
                        const cmtBtn = card.querySelector('.card-actions .action-btn:nth-child(3) .action-count');
                        if (cmtBtn) cmtBtn.textContent = d.post.comments.length;
                    }
                }
            } catch (e) {
                if (post) post.comments = (post.comments || []).filter(c => c.client_id !== clientId);
                document.getElementById(`cmt-${clientId}`)?.remove();
                if (input) input.value = text;
                toast('评论失败', 'error');
            } finally {
                if (input) delete input.dataset.sending;
            }
        }

        let _replyCtx = null; // { pid, replyToId, replyToUid, replyToName }
        function showReplyInput(pid, commentId, uid) {
            var u = users[uid] || {};
            var name = u.nickname || uid;
            _replyCtx = { pid: pid, replyToId: commentId, replyToUid: uid, replyToName: name };
            // Prefer in-comments input for smoother experience
            const ci = document.getElementById('ci-' + pid);
            if (ci) {
                ci.placeholder = `回复 @${name}…`;
                const row = ci.closest('.comment-input-row');
                if (row) {
                    row.classList.remove('replying');
                    void row.offsetWidth;
                    row.classList.add('replying');
                }
                ci.focus();
            }
        }
        function cancelReply() {
            _replyCtx = null;
            document.getElementById('pub-reply-indicator').style.display = 'none';
            document.getElementById('pub-txt').placeholder = '写下这一刻…（输入 @ 可以提到好友）';
            document.getElementById('pub-txt').value = '';
            closeModal('m-pub');
        }
        function clearReplyCtx(pid) {
            _replyCtx = null;
            var ci = document.getElementById('ci-' + pid);
            if (ci) {
                ci.placeholder = '写下评论…';
                const row = ci.closest('.comment-input-row');
                if (row) row.classList.remove('replying');
            }
        }


        // ── PUBLISH ───────────────────────────────────────────────────────
        const MAX_POST_IMAGES = 3;
        let selectedPostImages = [];
        let selectedPostVideo = null;

        function postImageKey(file) {
            return [file.name || 'clipboard', file.size || 0, file.lastModified || 0].join(':');
        }

        function renderPubImages() {
            const previews = document.getElementById('pub-image-previews');
            const zone = document.getElementById('pub-drop-zone');
            const hint = document.getElementById('pub-drop-hint');
            if (!previews || !zone) return;
            previews.innerHTML = (selectedPostVideo ? `<div class="pub-image-preview pub-video-preview"><video src="${selectedPostVideo.url}" muted playsinline controls></video><span>Pro · ${selectedPostVideo.duration.toFixed(1)} 秒</span><button type="button" class="pub-image-remove" onclick="clearPubVideo(event)" title="移除视频">×</button></div>` : '') + selectedPostImages.map((item, index) => `
                <div class="pub-image-preview">
                    <img src="${item.url}" alt="作品预览 ${index + 1}">
                    <button type="button" class="pub-image-remove" onclick="clearPubImage(event,${index})" title="移除第 ${index + 1} 张图片" aria-label="移除第 ${index + 1} 张图片">×</button>
                </div>`).join('');
            const isFull = Boolean(selectedPostVideo) || selectedPostImages.length >= MAX_POST_IMAGES;
            zone.classList.toggle('is-full', isFull);
            zone.setAttribute('aria-disabled', String(isFull));
            zone.tabIndex = isFull ? -1 : 0;
            if (hint) hint.textContent = selectedPostVideo ? '已选择 Pro 视频，可移除后更换' : (isFull
                ? '已选满 3 张，可移除后更换'
                : `拖入、粘贴或点击选择，还可添加 ${MAX_POST_IMAGES - selectedPostImages.length} 张；Pro 可发 15 秒视频`);
        }

        function addPostImages(files, source) {
            if (selectedPostVideo) { toast('视频不能与图片同时上传', 'error'); return 0; }
            const candidates = Array.from(files || []).filter(file => String(file.type || '').startsWith('image/'));
            if (!candidates.length) {
                toast(source === 'drop' ? '请拖入图片文件' : '只能上传图片作品', 'error');
                return 0;
            }
            const existingKeys = new Set(selectedPostImages.map(item => item.key));
            let added = 0;
            for (const file of candidates) {
                const key = postImageKey(file);
                if (existingKeys.has(key)) continue;
                if (selectedPostImages.length >= MAX_POST_IMAGES) break;
                selectedPostImages.push({ file, key, url: URL.createObjectURL(file) });
                existingKeys.add(key);
                added += 1;
            }
            renderPubImages();
            if (candidates.length > added && selectedPostImages.length >= MAX_POST_IMAGES) {
                toast('每个帖子最多上传 3 张图片', 'error');
            } else if (source === 'paste' && added) {
                toast(`已粘贴 ${added} 张图片`, 'success');
            }
            return added;
        }

        function videoDuration(file) {
            return new Promise((resolve, reject) => {
                const video = document.createElement('video');
                const url = URL.createObjectURL(file);
                video.preload = 'metadata';
                video.onloadedmetadata = () => { const duration = video.duration; URL.revokeObjectURL(url); resolve(duration); };
                video.onerror = () => { URL.revokeObjectURL(url); reject(new Error('视频无法识别')); };
                video.src = url;
            });
        }

        async function addPostVideoLegacy(file) {
            if (!currentUserIsPro()) { toast('15 秒视频帖子需要屿你 Pro', 'warn'); return; }
            if (selectedPostImages.length) { toast('视频不能与图片同时上传', 'error'); return; }
            if (file.size > 100 * 1024 * 1024) { toast('15 秒视频文件需小于 100 MB', 'error'); return; }
            try {
                const duration = await videoDuration(file);
                if (!Number.isFinite(duration) || duration <= 0 || duration > 15.05) { toast('Pro 视频帖子最长 15 秒', 'error'); return; }
                clearPubVideo();
                selectedPostVideo = { file, duration, url: URL.createObjectURL(file) };
                renderPubImages();
            } catch (error) { toast(error.message || '视频无法识别', 'error'); }
        }

        // Video publishing is available to every account; Pro only raises the limit.
        async function addPostVideo(file) {
            if (selectedPostImages.length) { toast('视频不能与图片同时上传', 'error'); return; }
            const isPro = currentUserIsPro();
            const maxSeconds = isPro ? 30.05 : 15.05;
            if (file.size > 100 * 1024 * 1024) { toast('视频文件需小于 100 MB', 'error'); return; }
            try {
                const duration = await videoDuration(file);
                if (!Number.isFinite(duration) || duration <= 0 || duration > maxSeconds) {
                    toast(`视频帖子最长 ${Math.floor(maxSeconds)} 秒`, 'error');
                    return;
                }
                clearPubVideo();
                const selection = { file, duration, url: URL.createObjectURL(file), isPro, token: '', uploadError: '' };
                selectedPostVideo = selection;
                renderPubImages();
                setPubUploadProgress(0, '准备上传视频');
                selection.uploadPromise = uploadPostVideo(file, setPubUploadProgress)
                    .then(data => {
                        selection.token = data.video_token;
                        selection.serverUrl = data.video_url;
                        selection.duration = Number(data.video_duration) || duration;
                        if (selectedPostVideo === selection || activePostPublishTask?.video === selection) {
                            setPubUploadProgress(100, activePostPublishTask ? '正在后台发布' : '视频已准备好');
                            if (!activePostPublishTask) setTimeout(() => {
                                if (selectedPostVideo === selection) setPubUploadProgress(null);
                            }, 900);
                        }
                        return data;
                    })
                    .catch(error => {
                        selection.uploadError = error.message || '视频上传失败';
                        if (selectedPostVideo === selection) {
                            setPubUploadProgress(null);
                            toast(selection.uploadError, 'error');
                        }
                        return null;
                    });
                const videoLabel = document.querySelector('.pub-video-preview span');
                if (videoLabel) videoLabel.textContent = `${isPro ? 'Pro ' : ''}视频 · ${duration.toFixed(1)} 秒`;
                const hint = document.getElementById('pub-drop-hint');
                if (hint) hint.textContent = `已选择 ${isPro ? 'Pro ' : ''}视频，最长 ${Math.floor(maxSeconds)} 秒`;
            } catch (error) { toast(error.message || '视频无法识别', 'error'); }
        }

        function showPubImage(file) {
            return addPostImages(file ? [file] : [], 'select');
        }

        async function previewPubImg(input) {
            const files = Array.from(input.files || []);
            const video = files.find(file => String(file.type || '').startsWith('video/'));
            if (video) await addPostVideo(video);
            else addPostImages(files, 'select');
            input.value = '';
        }

        function clearPubVideo(event) {
            if (event) { event.preventDefault(); event.stopPropagation(); }
            if (selectedPostVideo) URL.revokeObjectURL(selectedPostVideo.url);
            selectedPostVideo = null;
            renderPubImages();
        }

        function clearPubImage(event, index) {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
            }
            if (Number.isInteger(index)) {
                const removed = selectedPostImages.splice(index, 1)[0];
                if (removed) URL.revokeObjectURL(removed.url);
            } else {
                selectedPostImages.forEach(item => URL.revokeObjectURL(item.url));
                selectedPostImages = [];
            }
            const input = document.getElementById('pub-file');
            if (input) input.value = '';
            renderPubImages();
        }

        function initPubDropZone() {
            const zone = document.getElementById('pub-drop-zone');
            const input = document.getElementById('pub-file');
            if (!zone || !input || zone.dataset.bound === '1') return;
            zone.dataset.bound = '1';
            renderPubImages();
            zone.addEventListener('click', () => {
                if (!selectedPostVideo && selectedPostImages.length < MAX_POST_IMAGES) input.click();
            });
            zone.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (!selectedPostVideo && selectedPostImages.length < MAX_POST_IMAGES) input.click();
                }
            });
            ['dragenter', 'dragover'].forEach(type => zone.addEventListener(type, event => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
                zone.classList.add('is-dragging');
            }));
            zone.addEventListener('dragleave', event => {
                if (!zone.contains(event.relatedTarget)) zone.classList.remove('is-dragging');
            });
            zone.addEventListener('drop', event => {
                event.preventDefault();
                zone.classList.remove('is-dragging');
                const files = Array.from(event.dataTransfer.files || []);
                const video = files.find(file => String(file.type || '').startsWith('video/'));
                if (video) addPostVideo(video); else addPostImages(files, 'drop');
            });
            const textarea = document.getElementById('pub-txt');
            if (textarea) {
                textarea.addEventListener('paste', event => {
                    const files = Array.from(event.clipboardData?.items || [])
                        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
                        .map(item => item.getAsFile())
                        .filter(Boolean);
                    if (files.length) addPostImages(files, 'paste');
                });
            }
        }

        function setPubUploadProgress(value, label) {
            const box = document.getElementById('pub-upload-progress');
            const bar = document.getElementById('pub-upload-progress-bar');
            const number = document.getElementById('pub-upload-progress-value');
            const text = document.getElementById('pub-upload-progress-label');
            if (!box || !bar || !number || !text) return;
            if (value === null) { box.hidden = true; return; }
            box.hidden = false;
            const percent = Math.max(0, Math.min(100, Math.round(value)));
            bar.style.width = `${percent}%`;
            number.textContent = `${percent}%`;
            text.textContent = label || '正在上传';
        }

        function uploadPostForm(formData, onProgress) {
            return new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${API}/posts`, true);
                xhr.withCredentials = true;
                const token = localStorage.getItem('authToken') || sessionStorage.getItem('authToken') || '';
                if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                xhr.upload.addEventListener('progress', event => {
                    if (event.lengthComputable) onProgress(event.loaded / event.total * 100);
                });
                xhr.onload = () => {
                    let data;
                    try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) { reject(new Error('服务器返回无效结果')); return; }
                    resolve({ response: xhr, data });
                };
                xhr.onerror = () => reject(new Error('网络异常，请检查后端是否运行'));
                xhr.onabort = () => reject(new Error('上传已取消'));
                xhr.send(formData);
            });
        }

        function uploadPostVideo(file, onProgress) {
            return new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${API}/posts/video-upload`, true);
                xhr.withCredentials = true;
                xhr.timeout = 5 * 60 * 1000;
                const token = localStorage.getItem('authToken') || sessionStorage.getItem('authToken') || '';
                if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                xhr.upload.addEventListener('progress', event => {
                    if (event.lengthComputable) onProgress(Math.min(85, event.loaded / event.total * 85), '正在上传视频');
                });
                xhr.upload.addEventListener('load', () => onProgress(90, '正在优化视频'));
                xhr.onload = () => {
                    let data;
                    try { data = JSON.parse(xhr.responseText || '{}'); }
                    catch (_) { reject(new Error('服务器返回了无效结果')); return; }
                    if (xhr.status < 200 || xhr.status >= 300 || data.status !== 'success') {
                        reject(new Error(data.msg || '视频处理失败'));
                        return;
                    }
                    resolve(data);
                };
                xhr.onerror = () => reject(new Error('视频上传失败，请检查网络后重试'));
                xhr.ontimeout = () => reject(new Error('视频处理超时，请重试'));
                xhr.onabort = () => reject(new Error('视频上传已取消'));
                const form = new FormData();
                form.append('video', file, file.name || 'video.mp4');
                xhr.send(form);
            });
        }

        async function recoverPublishedPost(clientPostId) {
            if (!clientPostId) return null;
            try {
                const response = await fetch(
                    `${API}/posts?uid=${encodeURIComponent(curUser)}&page=1&per=50&_=${Date.now()}`,
                    { headers: authHeaders(), cache: 'no-store' }
                );
                const data = await response.json();
                return (data.posts || []).find(post => post.client_post_id === clientPostId) || null;
            } catch (_) {
                return null;
            }
        }

        let activePostPublishTask = null;

        function setBackgroundPublishState(active) {
            const openButton = document.getElementById('pub-open-btn');
            const submitButton = document.getElementById('pub-submit-btn');
            if (openButton) {
                openButton.classList.toggle('is-publishing', active);
                openButton.textContent = active ? '后台发布中…' : '✦ 分享回响';
            }
            if (submitButton) {
                submitButton.disabled = active;
                submitButton.textContent = active ? '后台发布中…' : ' 立即发布';
            }
        }

        function detachPublishComposer(task) {
            selectedPostImages = [];
            selectedPostVideo = null;
            shareContext = null;
            document.getElementById('pub-txt').value = '';
            document.getElementById('pub-priv').value = 'public';
            localStorage.removeItem(`YuNi_Draft_${curUser}`);
            clearShareContext();
            renderPubImages();
            closeModal('m-pub');
            setBackgroundPublishState(true);
            setPubUploadProgress(1, task.video ? '视频正在后台处理' : '正在后台发布');
        }

        function restorePublishComposer(task) {
            selectedPostImages = task.images;
            selectedPostVideo = task.video;
            shareContext = task.share;
            document.getElementById('pub-txt').value = task.text;
            document.getElementById('pub-priv').value = task.privacy;
            if (task.text) localStorage.setItem(`YuNi_Draft_${curUser}`, task.text);
            renderPubImages();
        }

        function releasePublishTaskMedia(task) {
            task.images.forEach(item => { if (item.url) URL.revokeObjectURL(item.url); });
            if (task.video?.url) URL.revokeObjectURL(task.video.url);
        }

        function finishPublishedPost(post, task) {
            toast('回响已发布', 'success');
            setPubUploadProgress(100, '发布成功');
            releasePublishTaskMedia(task);
            receiveRealtimePost(post);
            queueRecommendationRefresh(100);
        }

        async function doPub() {
            // If replying to a comment, use comment send logic
            if (_replyCtx) {
                const txt = (document.getElementById('pub-txt').value || '').trim();
                if (!txt) { toast('请写点内容', 'error'); return; }
                const btn = document.getElementById('pub-submit-btn');
                btn.textContent = '同步中…';
                btn.disabled = true;
                try {
                    const body = { pid: _replyCtx.pid, uid: curUser, action: 'comment', text: txt, reply_to: _replyCtx.replyToId, reply_uid: _replyCtx.replyToUid };
                    const r = await fetch(`${API}/interact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                    const d = await r.json();
                    if (d.status === 'success') {
                        const p = allPosts.find(x => x.id === _replyCtx.pid);
                        if (p) { p.comments = d.post.comments; }
                        toast(' 回复已发送！', 'success');
                    } else {
                        toast(d.msg || '回复失败', 'error');
                    }
                } catch (e) { toast('网络异常', 'error'); }
                cancelReply();
                btn.textContent = ' 立即发布';
                btn.disabled = false;
                return;
            }

            const txt = (document.getElementById('pub-txt').value || '').trim();
            if (!txt && !selectedPostImages.length && !selectedPostVideo && !shareContext) { toast('请写点内容或选择作品', 'error'); return; }
            if (activePostPublishTask) { toast('上一条回响仍在后台发布', 'info'); return; }

            const clientPostId = self.crypto?.randomUUID?.() || `post-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            const task = {
                clientPostId,
                text: txt,
                privacy: document.getElementById('pub-priv').value,
                images: selectedPostImages.slice(),
                video: selectedPostVideo,
                share: shareContext ? { ...shareContext } : null,
            };
            activePostPublishTask = task;
            detachPublishComposer(task);

            const fd = new FormData();
            fd.append('uid', curUser);
            fd.append('content', task.text);
            fd.append('privacy', task.privacy);
            fd.append('client_post_id', clientPostId);
            task.images.forEach(item => fd.append('images', item.file, item.file.name || 'clipboard-image.png'));
            if (task.share) fd.append('shared_post', task.share.pid);

            try {
                if (task.video) {
                    if (task.video.uploadPromise) await task.video.uploadPromise;
                    if (task.video.uploadError || !task.video.token) {
                        throw new Error(task.video.uploadError || '视频尚未准备完成');
                    }
                    fd.append('video_token', task.video.token);
                }
                const hasUpload = task.images.length > 0;
                const result = hasUpload
                    ? await uploadPostForm(fd, progress => setPubUploadProgress(progress, progress >= 100 ? '服务器处理中' : '正在后台上传'))
                    : { response: await fetch(`${API}/posts`, { method: 'POST', body: fd }), data: null };
                const r = result.response;
                let d = result.data || await r.json();

                if (!r.ok || d.status !== 'success') {
                    const recovered = await recoverPublishedPost(clientPostId);
                    if (!recovered) {
                        toast(d.msg || '发布失败，请重试', 'error');
                        return;
                    }
                    d = { status: 'success', post: recovered, recovered: true };
                }

                finishPublishedPost(d.post, task);
            } catch (e) {
                const recovered = await recoverPublishedPost(clientPostId);
                if (recovered) { finishPublishedPost(recovered, task); return; }
                restorePublishComposer(task);
                setPubUploadProgress(null);
                toast(`${e?.message || '网络异常'}，内容已恢复`, 'error');
            } finally {
                activePostPublishTask = null;
                setBackgroundPublishState(false);
                if (!selectedPostImages.length && !selectedPostVideo) {
                    setTimeout(() => setPubUploadProgress(null), 1400);
                }
            }
        }

        // ── FRIENDS ───────────────────────────────────────────────────────
        // Collapsible list utility
        const _listCache = {};
        function renderCollapsedList(el, items, renderFn, limit, listId) {
            if (!items.length) return false;
            if (items.length <= limit) {
                el.innerHTML = items.map(renderFn).join('');
                return false;
            }
            _listCache[listId] = { items, renderFn, expanded: false };
            el.innerHTML = `<div class="list-collapse-wrap">${items.slice(0, limit).map(renderFn).join('')}</div>` +
                `<div class="list-toggle" onclick="toggleCollapsedList('${listId}')">展开全部 (${items.length - limit} 条更多) ▾</div>`;
            return true;
        }
        function toggleCollapsedList(listId) {
            const cache = _listCache[listId];
            if (!cache) return;
            const el = document.getElementById(listId);
            if (!el) return;
            cache.expanded = !cache.expanded;
            const limit = listId === 'friend-list' ? 10 : listId === 'friend-pending-list' ? 8 : 8;
            if (cache.expanded) {
                el.innerHTML = `<div class="list-collapse-wrap list-expanding">${cache.items.map(cache.renderFn).join('')}</div>` +
                    `<div class="list-toggle" onclick="toggleCollapsedList('${listId}')">收起 ▴</div>`;
                const wrap = el.querySelector('.list-collapse-wrap');
                if (wrap) {
                    const fullH = wrap.scrollHeight;
                    requestAnimationFrame(() => {
                        wrap.classList.remove('list-expanding');
                        wrap.style.maxHeight = fullH + 'px';
                        wrap.style.opacity = '1';
                        const onDone = () => { wrap.style.maxHeight = 'none'; wrap.removeEventListener('transitionend', onDone); };
                        wrap.addEventListener('transitionend', onDone);
                    });
                }
            } else {
                const wrapEl = el.querySelector('.list-collapse-wrap');
                if (wrapEl) {
                    wrapEl.style.maxHeight = wrapEl.scrollHeight + 'px';
                    wrapEl.style.opacity = '1';
                    requestAnimationFrame(() => {
                        wrapEl.classList.add('list-collapsing');
                        wrapEl.style.maxHeight = '';
                        wrapEl.style.opacity = '';
                        setTimeout(() => {
                            el.innerHTML = `<div class="list-collapse-wrap">${cache.items.slice(0, limit).map(cache.renderFn).join('')}</div>` +
                                `<div class="list-toggle" onclick="toggleCollapsedList('${listId}')">展开全部 (${cache.items.length - limit} 条更多) ▾</div>`;
                        }, 380);
                    });
                }
            }
        }

        async function renderFriendRequests(refresh = true) {
            if (refresh) {
                await syncFriends();
                await syncUsers();
            }
            const pendingEl = document.getElementById('friend-pending-list');
            const pc = document.getElementById('fr-pending-count');
            const pending = myFriends.pending_in || [];
            if (pc) setBadge('fr-pending-count', pending.length);
            if (!pendingEl) return;

            if (!pending.length) {
                pendingEl.innerHTML = '<div class="empty-state"><span class="es-icon" style="font-size:36px"></span><p>暂无申请</p></div>';
            } else {
                renderCollapsedList(pendingEl, pending, u => friendItem(u, 'pending'), 8, 'friend-pending-list');
            }
        }

        async function renderFriends() {
            await renderFriendRequests();

            const listEl = document.getElementById('friend-list');
            if (!listEl) return;
            const frs = myFriends.list || [];
            if (!frs.length) {
                listEl.innerHTML = '<div class="empty-state"><span class="es-icon" style="font-size:36px"></span><p>快去结交好友吧</p></div>';
            } else {
                renderCollapsedList(listEl, frs, u => friendItem(u, 'friend'), 10, 'friend-list');
            }
        }

        let _allInteractions = [];
        let _intFilter = 'all';

        function renderInteractionItem(x) {
            const now = Date.now() / 1000;
            const timeAgo = (t) => {
                if (!t) return '';
                const d = now - t;
                if (d < 60) return '刚刚';
                if (d < 3600) return Math.floor(d/60) + '分钟前';
                if (d < 86400) return Math.floor(d/3600) + '小时前';
                return Math.floor(d/86400) + '天前';
            };
            const av = fixImgUrl(x.avatar) || 'https://api.dicebear.com/7.x/avataaars/svg?seed=' + encodeURIComponent(x.uid);
            let typeLabel, typeCls;
            if (x.type === 'like') { typeLabel = '点赞了你的作品'; typeCls = 'like'; }
            else if (x.type === 'comment') { typeLabel = '评论了你的作品'; typeCls = 'comment'; }
            else if (x.type === 'reply') { typeLabel = '回复了你的评论'; typeCls = 'comment'; }
            else { typeLabel = '@ 提到了你'; typeCls = 'mention'; }
            const preview = x.text ? esc(x.text).substring(0,40) : '';
            const clickAction = x.post_id ? ('openInteractionItem(\'' + x.id + '\',\'' + x.post_id + '\')') : '';
            return '<div class="int-item' + (x.unread ? ' unread' : '') + '"' + (clickAction ? ' onclick="' + clickAction + '" style="cursor:pointer"' : '') + '>' +
                '<div class="int-av" style="background-image:url(' + av + ')"></div>' +
                '<div style="flex:1;min-width:0;">' +
                    '<span style="font-weight:700;font-size:13px;">' + esc(x.nickname || x.uid) + '</span>' +
                    '<span class="int-type ' + typeCls + '" style="margin-left:6px;">' + typeLabel + '</span>' +
                    (preview ? '<div class="int-preview">' + preview + '</div>' : '') +
                '</div>' +
                '<span class="int-time">' + timeAgo(x.time) + '</span>' +
            '</div>';
        }

        function filterInteractions(type, btn) {
            _intFilter = type;
            document.querySelectorAll('.int-tab').forEach(b => b.classList.remove('active'));
            if (btn) btn.classList.add('active');
            const el = document.getElementById('interactions-list');
            if (!el) return;
            const items = type === 'all'
                ? _allInteractions
                : _allInteractions.filter(x => type === 'comment' ? ['comment', 'reply'].includes(x.type) : x.type === type);
            if (!items.length) {
                const labels = { like: '点赞', comment: '评论与回复', mention: '@提到' };
                el.innerHTML = '<div class="int-empty"><span class="es-icon" style="font-size:36px"></span><p>暂无' + (labels[type] || '') + '信息</p></div>';
                return;
            }
            const htmls = items.map(x => renderInteractionItem(x));
            delete _listCache['interactions-list'];
            renderCollapsedList(el, htmls, html => html, 8, 'interactions-list');
        }

        async function renderInteractions() {
            const el = document.getElementById('interactions-list');
            if (!el) return;
            try {
                const r = await fetch(API + '/notifs');
                const notifications = await r.json();
                if (!r.ok || !Array.isArray(notifications)) { el.innerHTML = '<div class="int-empty">加载失败</div>'; return; }
                const interactionTypes = new Set(['like', 'comment', 'reply', 'mention']);
                _allInteractions = notifications.filter(item => interactionTypes.has(item.type)).map(item => {
                    const actor = users[item.from] || {};
                    return {
                        id: item.id || '',
                        uid: item.from || '',
                        nickname: actor.nickname || item.from || '用户',
                        avatar: actor.avatar || '',
                        type: item.type,
                        post_id: item.ref_id || '',
                        text: item.content || '',
                        time: item.time || 0,
                        unread: !item.read
                    };
                });
                _allInteractions.sort((a,b) => (b.time||0) - (a.time||0));
                if (!_allInteractions.length) {
                    el.innerHTML = '<div class="int-empty"><span class="es-icon" style="font-size:36px"></span><p>暂无互动信息</p><p style="font-size:12px;">当有人点赞、评论或@你时会显示在这里</p></div>';
                    return;
                }
                // Reset tab to "all"
                _intFilter = 'all';
                document.querySelectorAll('.int-tab').forEach(b => b.classList.remove('active'));
                const allTab = document.querySelector('.int-tab');
                if (allTab) allTab.classList.add('active');
                const htmls = _allInteractions.map(x => renderInteractionItem(x));
                delete _listCache['interactions-list'];
                renderCollapsedList(el, htmls, html => html, 8, 'interactions-list');
            } catch(e) { el.innerHTML = '<div class="int-empty">加载失败</div>'; }
        }

        async function openInteractionItem(notificationId, postId) {
            const item = _allInteractions.find(entry => entry.id === notificationId);
            if (item) item.unread = false;
            try {
                await fetch(`${API}/notifs/read`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ notification_ids: [notificationId] })
                });
            } catch (error) {}
            beatHeart();
            if (postId) jumpToPost(postId);
        }

        function closeMessageHub() {
            const container = document.querySelector('.chat-container');
            if (container) container.classList.remove('hub-open');
        }

        async function openMessageHub(type = 'interactions') {
            activeMessageHub = type;
            activeChatUser = null;
            if (typeof Chat !== 'undefined') {
                Chat.target = null;
                Chat._renderSidebar();
                Chat._updateHeader();
            }
            if (window.chatITV) {
                clearInterval(window.chatITV);
                window.chatITV = null;
            }
            const container = document.querySelector('.chat-container');
            if (container) {
                container.classList.remove('in-conversation');
                container.classList.add('hub-open');
            }
            document.querySelectorAll('.message-hub-entry').forEach(entry => entry.classList.remove('active'));
            document.getElementById(`hub-entry-${type}`)?.classList.add('active');
            const interactionsSection = document.getElementById('hub-interactions-section');
            const requestsSection = document.getElementById('hub-requests-section');
            const title = document.getElementById('message-hub-title');
            if (interactionsSection) interactionsSection.hidden = type !== 'interactions';
            if (requestsSection) requestsSection.hidden = type !== 'requests';
            if (title) title.textContent = type === 'requests' ? '好友申请' : '互动消息';
            if (type === 'requests') {
                await renderFriendRequests();
            } else {
                _allInteractions.forEach(item => { item.unread = false; });
                setBadge('b-interact', 0);
                const markRead = fetch(`${API}/notifs/read`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ types: ['like', 'comment', 'reply', 'mention'] })
                }).catch(() => null);
                await renderInteractions();
                await markRead;
                _allInteractions.forEach(item => { item.unread = false; });
                filterInteractions(_intFilter, document.querySelector('.int-tab.active'));
                beatHeart();
            }
        }

        function friendItem(username, type) {
            const u = users[username] || {};
            const av = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${username}`;
            const nick = esc(u.nickname || username);
            let actions = '';
            if (type === 'pending') {
                actions = `<button class="btn-sm primary" onclick="acceptFriend('${username}')">接受</button>
               <button class="btn-sm ghost"   onclick="rejectFriend('${username}')">拒绝</button>`;
            } else if (type === 'friend') {
                actions = `<button class="btn-sm primary" onclick="openChatWith('${username}')">私信</button>
               <button class="btn-sm danger"  onclick="doBlock('${username}')">屏蔽</button>`;
            } else {
                actions = `<button class="btn-sm primary" onclick="sendFriendReq('${username}')">＋ 添加</button>`;
            }
            const online = labState.show_online && u.last_seen && (Date.now() / 1000 - u.last_seen) < 300;
            return `<div class="friend-item">
    <div class="fi-av" style="background-image:url(${av});position:relative;" onclick="showUserProfile('${username}')">
      ${online ? '<div class="fi-online"></div>' : ''}
    </div>
    <div style="flex:1;min-width:0;">
      <div class="fi-name">${nick}</div>
      <div class="fi-id">${online ? '在线' : (u.last_seen ? '离线' : '')} · ID ${publicUserId(username)}</div>
    </div>
    <div class="fi-actions">${actions}</div>
  </div>`;
        }

        async function sendFriendReq(to) {
            try {
                const r = await fetch(`${API}/friends/request`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ from: curUser, to })
                });
                const d = await r.json();
                if (d.status === 'success') {
                    toast('好友申请已发送 ', 'success');
                    await refreshFriendState();
                }
                else toast(d.msg || '发送失败', 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }
        async function acceptFriend(other) {
            await fetch(`${API}/friends/accept`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: curUser, other })
            });
            toast('已成为好友 ', 'success');
            await refreshFriendState();
            beatHeart();
        }
        async function rejectFriend(other) {
            await fetch(`${API}/friends/reject`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: curUser, other })
            });
            await refreshFriendState();
            beatHeart();
        }
        async function doBlock(target) {
            if (!confirm(`确定屏蔽 ${target}？`)) return;
            await fetch(`${API}/block`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: curUser, target })
            });
            toast('已屏蔽', 'success');
            await syncBlocks();
            renderFriends();
        }
        async function doUnblock(target) {
            await fetch(`${API}/block`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: curUser, target, action: 'unblock' })
            });
            toast('已解除屏蔽');
            await syncBlocks();
            renderBlockList();
        }

        // -- CHAT (left list + message area rendered by Chat object, APIs /api/chat/* and /api/msgs/*) --
        async function loadConversations() {
            if (typeof Chat !== 'undefined' && Chat.loadContacts) await Chat.loadContacts();
        }

        let chatPollTimer = null;
        async function openChatWith(username) {
            const isFriend = (myFriends.list || []).includes(username);
            if (!isFriend) {
                toast('请先添加好友后再私信', 'error');
                return;
            }
            const chatNav = document.querySelector('[data-view=chat]');
            if (!document.getElementById('v-chat').classList.contains('active')) {
                goView('chat', chatNav);
            }
            clearInterval(chatPollTimer);
            chatPollTimer = null;
            // Ensure Chat initialized before pick
            if (typeof Chat !== 'undefined' && Chat.pick) {
                if (!Chat.me) { Chat.me = curUser; await Chat.loadContacts(); }
                Chat.pick(username);
            }
        }

        async function renderChatMain(username, scrollToBottom = true) {
            const u = users[username] || {};
            const av = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${username}`;
            const nick = u.nickname || username;

            try {
                const r = await fetch(`${API}/messages?from=${curUser}&to=${username}`);
                const msgs = await r.json();
                const isFriend = (myFriends.list || []).includes(username);
                const latestMine = [...msgs].reverse().find(m => m.from === curUser);
                const latestMineId = latestMine ? latestMine.id : null;

                const chatMain = document.getElementById('chat-main');
                chatMain.innerHTML = `
      <div class="chat-header">
        <div class="chat-header-av" style="background-image:url(${av})"></div>
        <div class="chat-header-name">${esc(nick)}</div>
        <div class="chat-header-actions">
          ${isFriend ? '' : `<button class="btn-sm primary" onclick="sendFriendReq('${username}')">＋ 添加好友</button>`}
          <button class="btn-sm danger" onclick="doBlock('${username}');clearInterval(chatPollTimer)">屏蔽</button>
        </div>
      </div>
      <div class="chat-body" id="chat-body">
        ${msgs.map(m => renderMsg(m, latestMineId)).join('')}
      </div>
      <div class="chat-input-bar">
        <input type="file" id="chat-img-file" hidden accept="image/*" onchange="sendChatImg(this)">
        <input type="file" id="chat-aud-file" hidden accept="audio/*" onchange="sendChatAudio(this)">
        <button class="chat-tool-btn" onclick="document.getElementById('chat-img-file').click()" title="发送图片">图片</button>
        <div class="rec-indicator" id="rec-ind"><div class="rec-dot"></div> 录音中</div>
        <button class="chat-tool-btn" id="rec-btn" onclick="toggleRecord()" title="语音">语音</button>
        <input class="chat-input" id="legacy-chat-input" placeholder="发消息…"
          onkeydown="if(event.key==='Enter')sendChatMsg()">
        <button class="chat-send-btn" onclick="sendChatMsg()">➤</button>
      </div>`;

                if (scrollToBottom) {
                    const body = document.getElementById('chat-body');
                    if (body) body.scrollTop = body.scrollHeight;
                }
                // Refresh conv list unread
                loadConversations();
                beatHeart();
            } catch (e) { }
        }

        function renderMsg(m, latestMineId = null) {
            const mine = m.from === curUser;
            const u = users[mine ? curUser : m.from] || {};
            const av = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${m.from}`;
            let content = '';

            if (m.type === 'image') {
                content = `<img src="${m.file}" onclick="openLightbox('${m.file}')">`;
            } else if (m.type === 'audio') {
                content = `<audio controls src="${m.file}"></audio>`;
            } else if (m.type === 'share' && m.share) {
                content = `<div class="msg-share-card" onclick="scrollToPost('${m.share.pid}')">
      <div class="msg-share-label"> 分享的帖子</div>
      <div class="msg-share-text">${esc((m.share.text || '').slice(0, 60))}</div>
    </div>`;
            } else {
                content = esc(m.content);
            }

            const readStatus = (mine && m.id === latestMineId && m.read_receipt_enabled !== false)
                ? `<span class="msg-read-status ${m.read ? 'is-read' : ''}">${m.read ? '✓ 已读' : '未读'}</span>`
                : '';
            return `<div class="msg-row ${mine ? 'mine' : ''}">
    ${mine ? '' : `<div class="msg-av" style="background-image:url(${av})"></div>`}
    <div>
      <div class="msg-bubble">${content}</div>
      <div class="msg-time" style="text-align:${mine ? 'right' : 'left'}">${readStatus}${fmtTime(m.time)}</div>
    </div>
    ${mine ? `<div class="msg-av" style="background-image:url(${av})"></div>` : ''}
  </div>`;
        }

        async function sendChatMsg() {
            if (!activeChatUser) {
                toast('请先选择联系人', 'error');
                return;
            }
            const input = document.getElementById('legacy-chat-input');
            if (!input) return;
            const text = (input.value || '').trim();
            if (!text) {
                toast('请输入消息内容', 'error');
                return;
            }
            input.value = '';
            try {
                const r = await fetch(`${API}/messages/send`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ from: curUser, to: activeChatUser, type: 'text', content: text })
                });
                const d = await r.json();
                if (d.status === 'error') {
                    toast(d.msg || '发送失败', 'error');
                    input.value = text;
                    return;
                }
                renderChatMain(activeChatUser);
            } catch (e) { toast('发送失败，请检查网络连接', 'error'); input.value = text; }
        }

        async function sendChatImg(input) {
            if (!input.files[0] || !activeChatUser) return;
            const fd = new FormData();
            fd.append('from', curUser);
            fd.append('to', activeChatUser);
            fd.append('type', 'image');
            fd.append('file', input.files[0]);
            try {
                await fetch(`${API}/messages/send`, { method: 'POST', body: fd });
                input.value = '';
                renderChatMain(activeChatUser);
                toast('图片已发送 ', 'success');
            } catch (e) { toast('发送失败', 'error'); }
        }

        // Voice recording
        let mediaRecorder = null;
        let audioChunks = [];
        function toggleRecord() {
            if (mediaRecorder && mediaRecorder.state === 'recording') {
                mediaRecorder.stop();
            } else {
                navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
                    audioChunks = [];
                    mediaRecorder = new MediaRecorder(stream);
                    mediaRecorder.ondataavailable = e => audioChunks.push(e.data);
                    mediaRecorder.onstop = async () => {
                        const blob = new Blob(audioChunks, { type: 'audio/webm' });
                        const fd = new FormData();
                        fd.append('from', curUser);
                        fd.append('to', activeChatUser);
                        fd.append('type', 'audio');
                        fd.append('file', blob, 'voice.webm');
                        await fetch(`${API}/messages/send`, { method: 'POST', body: fd });
                        document.getElementById('rec-ind').classList.remove('active');
                        document.getElementById('rec-btn').textContent = '语音';
                        stream.getTracks().forEach(t => t.stop());
                        renderChatMain(activeChatUser);
                        toast('语音已发送 ', 'success');
                    };
                    mediaRecorder.start();
                    document.getElementById('rec-ind').classList.add('active');
                    document.getElementById('rec-btn').textContent = '⏹';
                }).catch(() => toast('麦克风权限被拒绝', 'error'));
            }
        }

        async function sharePostToChat(pid, text) {
            if (!activeChatUser) { toast('请先打开一个聊天窗口', 'error'); return; }
            const isFriend = (myFriends.list || []).includes(activeChatUser);
            if (!isFriend) { toast('只能分享给好友', 'error'); return; }
            const r = await fetch(`${API}/msgs/send`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    from: curUser, to: activeChatUser, type: 'share',
                    text: '[分享]', ref: pid
                })
            });
            const d = await r.json();
            if (d.status === 'success') {
                toast(`已分享给 ${users[activeChatUser]?.nickname || activeChatUser}`, 'success');
            } else {
                toast(d.msg || '分享失败', 'error');
            }
        }

        // ── GROUPS IN MESSAGES ────────────────────────────────────────────

        function openGroupFinder() {
            openModal('m-find-group');
            const input = document.getElementById('message-group-search');
            const results = document.getElementById('message-group-results');
            if (input) input.value = '';
            if (results) results.innerHTML = '<div class="group-finder-empty">输入群号可以精确查找</div>';
            setTimeout(() => input?.focus(), 120);
        }

        async function findGroupFromMessages() {
            const input = document.getElementById('message-group-search');
            const results = document.getElementById('message-group-results');
            const query = String(input?.value || '').trim();
            if (!results || !query) {
                toast('请输入群名或 8 位群号', 'warn');
                return;
            }
            results.innerHTML = '<div class="group-finder-empty">正在查找…</div>';
            try {
                const response = await fetch(`${API}/groups?uid=${encodeURIComponent(curUser)}&sort=recommend&q=${encodeURIComponent(query)}`);
                const groups = await response.json();
                if (!response.ok || !Array.isArray(groups)) throw new Error(groups.msg || '查找失败');
                results.innerHTML = groups.length ? groups.map(group => {
                    const joined = (group.members || []).includes(curUser);
                    const avatar = fixImgUrl(group.avatar) || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(group.id)}`;
                    return `<div class="group-finder-item">
                        <span class="group-conv-avatar" style="background-image:url(${avatar})"></span>
                        <span class="conv-copy"><strong>${esc(group.name)}</strong><small>群号 ${esc(group.display_id || '')} · ${group.member_count || (group.members || []).length} 位成员</small></span>
                        <button class="btn-sm ${joined ? 'ghost' : 'primary'}" type="button" onclick="${joined ? `closeModal('m-find-group');openGroupChat('${group.id}')` : `joinGroupFromFinder('${group.id}')`}">${joined ? '打开' : '加入'}</button>
                    </div>`;
                }).join('') : '<div class="group-finder-empty">没有找到这个群聊</div>';
            } catch (error) {
                results.innerHTML = '<button type="button" class="group-finder-retry" onclick="findGroupFromMessages()">查找失败，点击重试</button>';
            }
        }

        async function joinGroupFromFinder(gid) {
            await joinAndOpenGroup(gid);
            if (Chat.groupTarget === gid) closeModal('m-find-group');
        }

        async function doCreateGroup() {
            const name = (document.getElementById('group-name-input').value || '').trim();
            if (!name) { toast('请输入群组名称', 'error'); return; }
            try {
                const response = await fetch(`${API}/groups/create`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name })
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || data.status !== 'success') {
                    toast(data.msg || '群组建立失败', 'error');
                    return;
                }
                toast('群组建立成功', 'success');
                document.getElementById('group-name-input').value = '';
                closeModal('m-create-group');
                if (typeof Chat !== 'undefined') await Chat.loadContacts();
                setTimeout(() => openGroupChat(data.group.id), 120);
            } catch (error) {
                toast('群组建立失败，请检查网络连接', 'error');
            }
        }

        async function joinAndOpenGroup(gid) {
            try {
                const r = await fetch(`${API}/groups/join/v2`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, gid })
                });
                const d = await r.json();
                if (d.status === 'success' || (d.msg && d.msg.includes('已是成员'))) {
                    await Chat.loadContacts();
                    openGroupChat(gid);
                } else if (d.msg && d.msg.includes('密码')) {
                    const pw = prompt('该群组需要密码验证，请输入密码:');
                    if (!pw) return;
                    const r2 = await fetch(`${API}/groups/join/v2`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ uid: curUser, gid, password: pw })
                    });
                    const d2 = await r2.json();
                    if (d2.status === 'success') { toast('已加入群组', 'success'); await Chat.loadContacts(); openGroupChat(gid); }
                    else { toast(d2.msg || '加入失败', 'error'); }
                } else {
                    toast(d.msg || '加入失败', 'error');
                }
            } catch (e) { toast('加入失败', 'error'); }
        }

        function openGroupChat(gid) {
            const chatNav = document.querySelector('[data-view=chat]');
            if (!document.getElementById('v-chat').classList.contains('active')) goView('chat', chatNav);
            Chat.pickGroup(gid);
        }

        async function toggleGroupMute() {
            if (!activeGroupId) return;
            const current = ((users[curUser] || {}).muted_groups || []).includes(activeGroupId);
            try {
                const response = await fetch(`${API}/groups/mute`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ gid: activeGroupId, mute: !current })
                });
                const data = await response.json();
                if (!response.ok || data.status !== 'success') {
                    toast(data.msg || '设置失败', 'error');
                    return;
                }
                if (!users[curUser]) users[curUser] = {};
                users[curUser].muted_groups = data.muted_groups || [];
                if (typeof Chat !== 'undefined') Chat._updateHeader();
                toast(data.muted ? '已开启群聊免打扰' : '已恢复群聊提醒', 'success');
            } catch (error) {
                toast('设置失败，请检查网络', 'error');
            }
        }

        // ── PROFILE ───────────────────────────────────────────────────────
        let profileTab = 'posts';
        async function renderProfile() {
            await syncUsers();
            const me = users[curUser] || {};
            const av = fixImgUrl(me.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${curUser}`;
            document.getElementById('p-av').style.backgroundImage = `url(${av})`;
            document.getElementById('p-nick').textContent = me.nickname || '用户';
            document.getElementById('p-uid').textContent = `ID: ${publicUserId(curUser)}`;
            document.getElementById('p-bio').textContent = me.bio || '还没有签名';

            const myPostsCount = allPosts.filter(p => p.author === curUser).length;
            document.getElementById('ps-posts').textContent = myPostsCount;
            document.getElementById('ps-friends').textContent = (myFriends.list || []).length;

            switchProfileTab(profileTab);
        }
        async function switchProfileTab(tab) {
            profileTab = tab;
            document.querySelectorAll('[id^="ptab-"]').forEach(b => { b.className = 'btn-sm ghost'; });
            const activeBtn = document.getElementById('ptab-' + tab);
            if (activeBtn) activeBtn.className = 'btn-sm primary';
            const grid = document.getElementById('my-posts-grid');
            const creatorDash = document.getElementById('creator-dashboard');

            // Hide both content areas first
            if (grid) grid.style.display = 'none';
            if (creatorDash) creatorDash.style.display = 'none';

            if (tab === 'creator') {
                if (creatorDash) {
                    creatorDash.style.display = '';
                    creatorDash.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:20px;">加载中…</div>';
                    try {
                        const r = await fetch(`${API}/creator/stats?uid=${curUser}`);
                        const d = await r.json();
                        if (d.status === 'success') {
                            renderCreatorDashboard(creatorDash, d);
                        } else {
                            creatorDash.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:40px;">加载失败</div>';
                        }
                    } catch (e) { creatorDash.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:20px;">加载失败</div>'; }
                }
                return;
            }

            if (!grid) return;
            grid.style.display = '';
            grid.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:20px;">加载中…</div>';
            try {
                let posts = [];
                if (tab === 'posts') {
                    const r = await fetch(`${API}/posts?uid=${curUser}&caller=${curUser}`);
                    posts = (await r.json()).posts || [];
                } else {
                    // Likes / favorites: fetch all posts then filter
                    const r = await fetch(`${API}/posts?per=50&caller=${curUser}`);
                    const all = (await r.json()).posts || [];
                    posts = all.filter(p => (tab === 'likes' ? p.likes : p.stars || []).includes(curUser));
                }
                // Merge into allPosts so loadComments can find them
                posts.forEach(p => {
                    const idx = allPosts.findIndex(x => x.id === p.id);
                    if (idx >= 0) allPosts[idx] = p; else allPosts.push(p);
                });
                grid.innerHTML = '';
                if (!posts.length) {
                    grid.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:40px;">暂无内容</div>';
                } else {
                    posts.forEach((p, i) => {
                        const card = buildPostCard(p);
                        card.style.animationDelay = `${i * 0.05}s`;
                        card.style.animation = 'viewIn 0.4s var(--spring) forwards';
                        card.style.animationDelay = `${i * 0.05}s`;
                        grid.appendChild(card);
                    });
                }
            } catch (e) { grid.innerHTML = '<div style="text-align:center;color:var(--text-3);padding:20px;">加载失败</div>'; }
        }

        function renderCreatorDashboard(ct, d) {
            const totalPosts = d.total_posts || 0;
            const totalLikes = d.total_likes || 0;
            const totalComments = d.total_comments || 0;
            const totalStars = d.total_stars || 0;
            const engagementRate = totalPosts > 0 ? ((totalLikes + totalComments * 2 + totalStars * 3) / totalPosts).toFixed(1) : '0.0';

            let postsHtml = '';
            if (d.posts && d.posts.length) {
                postsHtml = d.posts.map(p => `
                    <div class="creator-post-row" style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--glass-border);">
                        <div style="width:44px;height:44px;border-radius:10px;background-size:cover;background-position:center;flex-shrink:0;${getPostImages(p)[0] ? 'background-image:url(' + fixImgUrl(getPostImages(p)[0]) + ')' : 'background:var(--glass);display:flex;align-items:center;justify-content:center;font-size:18px;'}"></div>
                        <div style="flex:1;min-width:0;">
                            <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(p.content || '(无文字)')}</div>
                            <div style="font-size:11px;color:var(--text-3);">${fmtTime(p.time)} · ${esc(p.island || '综合岛')}</div>
                        </div>
                        <div style="display:flex;gap:10px;font-size:12px;color:var(--text-2);text-align:center;">
                            <div><br>${p.likes_count}</div>
                            <div><br>${p.comments_count}</div>
                            <div><br>${p.stars_count}</div>
                        </div>
                    </div>
                `).join('');
            } else {
                postsHtml = '<div style="text-align:center;color:var(--text-3);padding:20px;">还没有发布帖子</div>';
            }

            ct.innerHTML = `
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px;margin-bottom:20px;">
                    <div class="card" style="text-align:center;padding:16px;">
                        <div style="font-size:28px;font-weight:900;">${totalPosts}</div>
                        <div style="font-size:12px;color:var(--text-3);">发布动态</div>
                    </div>
                    <div class="card" style="text-align:center;padding:16px;">
                        <div style="font-size:28px;font-weight:900;">${totalLikes}</div>
                        <div style="font-size:12px;color:var(--text-3);">收到点赞</div>
                    </div>
                    <div class="card" style="text-align:center;padding:16px;">
                        <div style="font-size:28px;font-weight:900;">${totalComments}</div>
                        <div style="font-size:12px;color:var(--text-3);">收到评论</div>
                    </div>
                    <div class="card" style="text-align:center;padding:16px;">
                        <div style="font-size:28px;font-weight:900;">${totalStars}</div>
                        <div style="font-size:12px;color:var(--text-3);">被收藏</div>
                    </div>
                    <div class="card" style="text-align:center;padding:16px;">
                        <div style="font-size:28px;font-weight:900;color:var(--accent);">${engagementRate}</div>
                        <div style="font-size:12px;color:var(--text-3);">互动率</div>
                    </div>
                </div>
                <div class="card">
                    <h4 style="margin:0 0 14px 0;"> 帖子详情</h4>
                    ${postsHtml}
                </div>
            `;
        }

        async function uploadAvatar(input) {
            if (!input.files[0]) return;
            const fd = new FormData();
            fd.append('uid', curUser);
            fd.append('avatar', input.files[0]);
            try {
                const r = await fetch(`${API}/profile/update`, { method: 'POST', body: fd });
                const d = await r.json();
                if (d.status === 'success') {
                    toast('头像已更新 ', 'success');
                    await syncUsers();
                    initUI();
                    renderProfile();
                }
            } catch (e) { toast('上传失败', 'error'); }
        }

        async function saveProfile() {
            const fd = new FormData();
            fd.append('uid', curUser);
            fd.append('nickname', document.getElementById('edit-nick').value.trim());
            fd.append('display_id', document.getElementById('edit-did').value.trim());
            fd.append('bio', document.getElementById('edit-bio').value.trim());
            fd.append('dnd', dndOn ? 'true' : 'false');
            try {
                const r = await fetch(`${API}/profile/update`, { method: 'POST', body: fd });
                const d = await r.json();
                if (d.status === 'success') {
                    toast('岛屿装修成功', 'success');
                    closeModal('m-edit');
                    await syncUsers();
                    initUI();
                }
            } catch (e) { toast('保存失败', 'error'); }
        }

        function toggleDND() {
            dndOn = !dndOn;
            labState.dnd = dndOn;
            saveLab();
            updateDNDUI();
        }
        function updateDNDUI() {
            const t = document.getElementById('dnd-toggle');
            const l = document.getElementById('dnd-label');
            t.classList.toggle('on', dndOn);
            l.textContent = dndOn ? '已开启' : '已关闭';
        }

        // ── USER PROFILE MODAL ────────────────────────────────────────────
        function showUserProfile(username) {
            if (username === curUser) {
                goView('profile', document.querySelector('[data-view=profile]'));
                return;
            }
            const u = users[username] || {};
            const av = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${username}`;
            const nick = u.nickname || username;
            document.getElementById('up-av').style.backgroundImage = `url(${av})`;
            document.getElementById('up-nick').textContent = nick;
            document.getElementById('up-uid').textContent = `数字 ID: ${publicUserId(username)}`;
            document.getElementById('up-bio').textContent = u.bio || '';

            const isFriend = (myFriends.list || []).includes(username);
            const isPending = (myFriends.pending_out || []).includes(username);
            const isBlocked = myBlocks.includes(username);

            let btns = '';
            if (!isBlocked) {
                btns += isFriend
                    ? `<button class="btn-full secondary" onclick="openChatWith('${username}');closeModal('m-user-profile')"> 发私信</button>`
                    : isPending
                        ? `<button class="btn-full secondary" disabled>申请已发送…</button>`
                        : `<button class="btn-full" onclick="sendFriendReq('${username}')">＋ 添加好友</button>`;
                btns += `<button class="btn-full danger" onclick="doBlock('${username}');closeModal('m-user-profile')"> 屏蔽</button>`;
            } else {
                btns = `<button class="btn-full secondary" onclick="doUnblock('${username}');closeModal('m-user-profile')">解除屏蔽</button>`;
            }
            document.getElementById('up-actions').innerHTML = btns;
            // Load this user's posts
            const postsDiv = document.getElementById('up-posts');
            if (postsDiv) {
                postsDiv.innerHTML = '<div style="text-align:center;color:var(--text-3);font-size:12px;">加载中…</div>';
                fetch(`${API}/posts?uid=${encodeURIComponent(username)}&per=10&caller=${curUser}`).then(r => r.json()).then(d => {
                    const posts = d.posts || [];
                    if (!posts.length) {
                        postsDiv.innerHTML = '<div style="text-align:center;color:var(--text-3);font-size:13px;padding:20px;">暂无动态</div>';
                    } else {
                        postsDiv.innerHTML = '<div style="font-weight:700;font-size:14px;margin-bottom:10px;color:var(--text-2);"> 最近动态</div>' +
                            posts.map(p => {
                                const card = buildPostCard(p);
                                return card.outerHTML;
                            }).join('');
                    }
                }).catch(() => { postsDiv.innerHTML = ''; });
            }
            openModal('m-user-profile');
        }

        // ── BLOCK LIST ────────────────────────────────────────────────────
        async function renderBlockList() {
            await syncBlocks();
            const el = document.getElementById('block-list-render');
            if (!myBlocks.length) {
                el.innerHTML = '<div style="color:var(--text-3);font-size:14px;padding:10px 0">黑名单为空</div>';
                return;
            }
            el.innerHTML = myBlocks.map(u => {
                const info = users[u] || {};
                const av = fixImgUrl(info.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${u}`;
                return `<div class="friend-item">
      <div class="fi-av" style="background-image:url(${av})"></div>
      <div style="flex:1"><div class="fi-name">${esc(info.nickname || u)}</div></div>
      <button class="btn-sm ghost" onclick="doUnblock('${u}');renderBlockList()">解除</button>
    </div>`;
            }).join('');
        }
        document.getElementById('m-block-list').addEventListener('click', e => {
            if (e.target === document.getElementById('m-block-list')) return;
        });


        function applyLab() {
            document.body.classList.toggle('dark', !!labState.dark);
            document.documentElement.style.setProperty('--blur-val', labState.blur_high ? '22px' : '12px');
            if (labState.compact) {
                document.documentElement.style.setProperty('--r-xl', '20px');
                document.body.classList.add('compact-posts');
            } else {
                document.documentElement.style.setProperty('--r-xl', '28px');
                document.body.classList.remove('compact-posts');
            }
            if (labState.font_cute) {
                document.body.style.fontFamily = "'Ma Shan Zheng', cursive, sans-serif";
            } else {
                document.body.style.fontFamily = "'Noto Sans SC',-apple-system,sans-serif";
            }

            const musicEnabled = labState.bg_music !== false;
            localStorage.setItem('YuNi_MusicEnabled', musicEnabled ? '1' : '0');
            if (bgMusic) {
                bgMusic.volume = 0.35;
                if (musicEnabled) {
                    const savedPosition = Number(localStorage.getItem('YuNi_MusicPosition') || 0);
                    if (!_musicStarted && savedPosition > 0 && Number.isFinite(savedPosition)) {
                        try { bgMusic.currentTime = savedPosition; } catch (e) {}
                    }
                    bgMusic.play().then(() => { _musicStarted = true; }).catch(() => {});
                } else {
                    if (Number.isFinite(bgMusic.currentTime)) {
                        localStorage.setItem('YuNi_MusicPosition', String(bgMusic.currentTime));
                    }
                    bgMusic.pause();
                    _musicStarted = false;
                }
            }

            const wallpaperOn = labState.wallpaper === true || labState.wallpaper === 'true';
            if (bgVideo) {
                panelWallpaper?.setEnabled(wallpaperOn);
            }
        }


        // ── SEARCH ────────────────────────────────────────────────────────
        let searchTimer = null;
        let searchLastQ = '';
        let searchRequestId = 0;
        async function doSearch(q) {
            clearTimeout(searchTimer);
            const res = document.getElementById('search-results');
            const trimmed = q.trim();
            const requestId = ++searchRequestId;

            if (!trimmed) {
                res.classList.remove('open');
                res.innerHTML = '';
                searchLastQ = '';
                return;
            }

            searchLastQ = trimmed;

            searchTimer = setTimeout(async () => {
                try {
                    const r = await fetch(`${API}/search?q=${encodeURIComponent(trimmed)}&kind=all`);
                    const d = await r.json();
                    const input = document.getElementById('search-input');
                    if (requestId !== searchRequestId || !input || input.value.trim() !== trimmed) return;
                    renderSearchResults(d, res);
                } catch (e) { }
            }, 200);
        }

        function renderSearchResults(d, el) {
            const wasOpen = el.classList.contains('open');
            const users_r = (d.users || []).slice(0, 5);
            const posts_r = (d.posts || []).slice(0, 5);
            let html = '';

            if (users_r.length) {
                html += '<div class="sr-section-title">用户</div>';
                html += users_r.map((u, i) => `
      <div class="sr-item" onclick="showUserProfile('${u.username}');closeSearch()">
        <div class="sr-av" style="background-image:url(${fixImgUrl(u.avatar)})"></div>
        <div><div class="sr-name">${esc(u.nickname || '用户')}</div><div class="sr-sub">ID ${publicUserId(u.uid || u.username)}</div></div>
      </div>`).join('');
            }
            if (posts_r.length) {
                html += '<div class="sr-section-title">帖子</div>';
                html += posts_r.map((p, i) => {
                    const a = p.author_info || {};
                    const av = fixImgUrl(a.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.author}`;
                    return `<div class="sr-item" onclick="scrollToPost('${p.id}');closeSearch()">
        <div class="sr-av" style="background-image:url(${av})"></div>
        <div class="sr-post-text">${esc((p.content || '').slice(0, 40))}</div>
      </div>`;
                }).join('');
            }
            if (!html) html = '<div class="sr-empty">没有找到结果</div>';

            el.innerHTML = html;
            el.style.opacity = '1';
            el.style.transform = 'translateY(0)';
            if (!wasOpen) el.classList.add('open');
        }
        function closeSearch() {
            clearTimeout(searchTimer);
            searchRequestId++;
            const el = document.getElementById('search-results');
            const input = document.getElementById('search-input');
            if (!el || !input) return;
            el.classList.remove('open');
            el.style.opacity = '';
            el.style.transform = '';
            input.value = '';
            el.innerHTML = '';
            searchLastQ = '';
        }

        function scrollToPost(pid) {
            goView('explore', document.querySelector('[data-view=explore]'));
            setTimeout(() => {
                const card = document.querySelector(`.post-card[data-pid="${pid}"]`);
                if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); card.style.outline = '2px solid var(--accent)'; setTimeout(() => card.style.outline = '', 2000); }
            }, 600);
        }

        // ── CONTEXT MENU ──────────────────────────────────────────────────
        function openCtxMenu(e, pid, isMe) {
            e.stopPropagation();
            ctxPost = pid;
            const menu = document.getElementById('ctx-menu');
            menu.classList.add('open');
            menu.style.top = `${Math.min(e.clientY, window.innerHeight - 200)}px`;
            menu.style.left = `${Math.min(e.clientX, window.innerWidth - 200)}px`;
            document.getElementById('ctx-delete').style.display = isMe ? 'flex' : 'none';
            document.getElementById('ctx-report').style.display = isMe ? 'none' : 'flex';
            document.addEventListener('click', closeCtxMenu, { once: true });
        }
        function closeCtxMenu() { document.getElementById('ctx-menu').classList.remove('open'); }

        async function ctxAction(action) {
            const pid = ctxPost;
            closeCtxMenu();
            if (!pid) return;
            const post = allPosts.find(p => p.id === pid);

            if (action === 'delete') {
                if (!confirm('确定删除？')) return;
                await fetch(`${API}/posts`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, post_id: pid })
                });
                toast('已删除 ', 'success');
                await syncPosts();
                renderExplore();
            }
            if (action === 'reply') {
                const sec = document.getElementById(`cs-${pid}`);
                if (!sec) return;
                sec.classList.add('open');
                loadComments(pid);
                setTimeout(() => {
                    sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    const inp = document.getElementById(`ci-${pid}`);
                    if (inp) inp.focus();
                }, 200);
            }
            if (action === 'share') {
                sharePost(pid);
            }
            if (action === 'report') {
                if (post && post.author === curUser) {
                    toast('不能举报自己的内容', 'error');
                    return;
                }
                try {
                    const r = await fetch(`${API}/admin/reports`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ type: 'post', target_id: pid, post_id: pid })
                    });
                    if (r.ok) toast('举报已提交，管理员将尽快处理 ');
                    else { const d = await r.json(); toast(d.msg || '举报失败', 'error'); }
                } catch(e) { toast('举报失败', 'error'); }
            }
        }

        // ── SHARE POST ────────────────────────────────────────────────────
        let _sharePid = null;
        let _shareTarget = null;
        let _shareSending = false;
        function sharePost(pid) {
            const post = allPosts.find(p => p.id === pid);
            if (!post) { toast('帖子不存在', 'error'); return; }
            _sharePid = pid;
            _shareTarget = null;
            _shareSending = false;
            const author = users[post.author] || {};
            const preview = (post.content || '').substring(0, 80);
            document.getElementById('share-post-preview').innerHTML =
                `<strong>${esc(author.nickname || post.author)}</strong><span>${esc(preview || '[图片帖子]')}${(post.content||'').length>80?'…':''}</span>`;
            document.getElementById('share-search').value = '';
            updateShareConfirmButton();
            shareSearch();
            openModal('m-share');
        }

        function updateShareConfirmButton() {
            const btn = document.getElementById('share-confirm-btn');
            if (!btn) return;
            btn.disabled = !_shareTarget || _shareSending;
            btn.textContent = _shareSending ? '正在分享…' : '确认分享';
        }

        function selectShareTarget(type, id) {
            _shareTarget = { type, id };
            shareSearch();
            updateShareConfirmButton();
        }

        function shareSearch() {
            const q = (document.getElementById('share-search').value || '').trim().toLowerCase();
            const el = document.getElementById('share-results');
            const friends = (myFriends.list || []).filter(f => {
                const u = users[f] || {};
                return !q || (u.nickname || f || '').toLowerCase().includes(q) || (f || '').toLowerCase().includes(q);
            }).slice(0, q ? 12 : 20);
            const groups = Object.values(myGroups || {}).filter(g => !q || (g.name || '').toLowerCase().includes(q)).slice(0, q ? 8 : 12);
            let html = '';
            if (friends.length) {
                html += '<div class="share-section-label">好友</div>';
                friends.forEach(f => {
                    const u = users[f] || {};
                    const av = fixImgUrl(u.avatar) || 'https://api.dicebear.com/7.x/avataaars/svg?seed=' + encodeURIComponent(f);
                    const selected = _shareTarget && _shareTarget.type === 'dm' && _shareTarget.id === f;
                    html += `<button class="share-target${selected ? ' selected' : ''}" type="button" onclick="selectShareTarget('dm','${f}')" aria-pressed="${selected}">
                        <div class="mention-av" style="background-image:url(${av})"></div>
                        <span class="share-target-copy"><strong>${esc(u.nickname || f)}</strong><small>@${esc(f)}</small></span>
                        <span class="share-target-check">✓</span>
                    </button>`;
                });
            }
            if (groups.length) {
                html += '<div class="share-section-label">群聊</div>';
                groups.forEach(g => {
                    const selected = _shareTarget && _shareTarget.type === 'group' && _shareTarget.id === g.id;
                    html += `<button class="share-target${selected ? ' selected' : ''}" type="button" onclick="selectShareTarget('group','${g.id}')" aria-pressed="${selected}">
                        <div class="mention-av share-group-avatar">群</div>
                        <span class="share-target-copy"><strong>${esc(g.name)}</strong><small>${(g.members||[]).length}人</small></span>
                        <span class="share-target-check">✓</span>
                    </button>`;
                });
            }
            if (!html) html = `<div class="share-empty">${q ? '未找到匹配的好友或群聊' : '暂无可分享的好友或群聊'}</div>`;
            el.innerHTML = html;
        }

        async function confirmSharePost() {
            if (!_shareTarget || _shareSending) return;
            _shareSending = true;
            updateShareConfirmButton();
            const target = _shareTarget;
            const ok = target.type === 'dm'
                ? await shareToDm(target.id)
                : await shareToGroup(target.id);
            _shareSending = false;
            updateShareConfirmButton();
            if (ok) closeModal('m-share');
        }

        async function shareToDm(uid) {
            const post = allPosts.find(p => p.id === _sharePid);
            if (!post) return false;
            const txt = ' 分享了一个帖子: ' + (post.content || '[图片]').substring(0, 100);
            try {
                const r = await fetch(`${API}/msgs/send`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ to: uid, text: txt, type: 'text', ref: _sharePid })
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok || d.status === 'error') throw new Error(d.msg || '分享失败');
                toast('已分享到私信', 'success');
                return true;
            } catch (e) { toast(e.message || '分享失败', 'error'); return false; }
        }
        async function shareToGroup(gid) {
            const post = allPosts.find(p => p.id === _sharePid);
            if (!post) return false;
            const txt = ' 分享了一个帖子: ' + (post.content || '[图片]').substring(0, 100);
            try {
                const fd = new FormData();
                fd.append('gid', gid);
                fd.append('text', txt);
                fd.append('type', 'text');
                fd.append('ref', _sharePid);
                const r = await fetch(`${API}/groups/msg/send`, { method: 'POST', body: fd });
                const d = await r.json().catch(() => ({}));
                if (!r.ok || d.status === 'error') throw new Error(d.msg || '分享失败');
                toast('已分享到群聊', 'success');
                return true;
            } catch (e) { toast(e.message || '分享失败', 'error'); return false; }
        }

        function clearShareContext() {
            shareContext = null;
            document.getElementById('share-preview').style.display = 'none';
            document.getElementById('pub-txt').placeholder = '写下这一刻…（输入 @ 可以提到好友）';
        }

        // ── @MENTION AUTOCOMPLETE ──────────────────────────────────────────
        let _mentionActive = false;
        let _mentionIdx = 0;
        let _mentionResults = [];

        function setupMention() {
            const ta = document.getElementById('pub-txt');
            if (!ta) return;
            ta.addEventListener('input', function(e) {
                const val = ta.value;
                const cursorPos = ta.selectionStart;
                const textBeforeCursor = val.substring(0, cursorPos);
                const atMatch = textBeforeCursor.match(/@(\S*)$/);
                const dd = document.getElementById('mention-dd');
                if (atMatch) {
                    const query = atMatch[1].toLowerCase();
                    _mentionResults = Object.values(users).filter(u => {
                        const name = (u.nickname || '').toLowerCase();
                        const displayId = String(u.display_id || '');
                        return /^\d{8}$/.test(displayId) && (name.includes(query) || displayId.includes(query));
                    }).slice(0, 6);
                    if (_mentionResults.length) {
                        _mentionIdx = 0;
                        _mentionActive = true;
                        dd.innerHTML = _mentionResults.map((u, i) => {
                            const av = fixImgUrl(u.avatar) || 'https://api.dicebear.com/7.x/avataaars/svg?seed=' + encodeURIComponent(u.display_id || '');
                            return '<div class="mention-item' + (i===0?' active':'') + '" data-idx="' + i + '" onmousedown="event.preventDefault();selectMention(' + i + ')">' +
                                '<div class="mention-av" style="background-image:url(' + av + ')"></div>' +
                                '<span>' + esc(u.nickname || '用户') + ' <span style="color:var(--text-3);font-size:11px;">@' + esc(u.display_id || '') + '</span></span>' +
                            '</div>';
                        }).join('');
                        dd.style.display = 'block';
                        return;
                    }
                }
                _mentionActive = false;
                dd.style.display = 'none';
            });
            ta.addEventListener('keydown', function(e) {
                if (!_mentionActive) return;
                const dd = document.getElementById('mention-dd');
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    _mentionIdx = Math.min(_mentionIdx + 1, _mentionResults.length - 1);
                    updateMentionHighlight(dd);
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    _mentionIdx = Math.max(_mentionIdx - 1, 0);
                    updateMentionHighlight(dd);
                } else if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    selectMention(_mentionIdx);
                } else if (e.key === 'Escape') {
                    _mentionActive = false;
                    dd.style.display = 'none';
                }
            });
            ta.addEventListener('blur', function() {
                setTimeout(() => { document.getElementById('mention-dd').style.display = 'none'; _mentionActive = false; }, 200);
            });
        }

        function updateMentionHighlight(dd) {
            dd.querySelectorAll('.mention-item').forEach((el, i) => {
                el.classList.toggle('active', i === _mentionIdx);
            });
        }

        function selectMention(idx) {
            const u = _mentionResults[idx];
            if (!u) return;
            const ta = document.getElementById('pub-txt');
            const val = ta.value;
            const cursorPos = ta.selectionStart;
            const textBeforeCursor = val.substring(0, cursorPos);
            const atIdx = textBeforeCursor.lastIndexOf('@');
            const newVal = val.substring(0, atIdx) + '@' + u.display_id + ' ' + val.substring(cursorPos);
            ta.value = newVal;
            document.getElementById('mention-dd').style.display = 'none';
            _mentionActive = false;
            const newPos = atIdx + u.display_id.length + 2;
            ta.setSelectionRange(newPos, newPos);
            ta.focus();
        }

        // Call setupMention on boot
        setTimeout(setupMention, 500);

        // ── @Mention for Comments ──────────────────────────────────────────
        let _cmtMentionActive = null; // current pid
        let _cmtMentionIdx = 0;
        let _cmtMentionResults = [];

        function handleCmtInput(e, pid) {
            const inp = e.target;
            const val = inp.value;
            const cursorPos = inp.selectionStart;
            const textBeforeCursor = val.substring(0, cursorPos);
            const atMatch = textBeforeCursor.match(/@(\S*)$/);
            const dd = document.getElementById('cmt-dd-' + pid);
            if (!dd) return;
            if (atMatch) {
                const query = atMatch[1].toLowerCase();
                _cmtMentionResults = Object.values(users).filter(u => {
                    const name = (u.nickname || '').toLowerCase();
                    const displayId = String(u.display_id || '');
                    return /^\d{8}$/.test(displayId) && (name.includes(query) || displayId.includes(query));
                }).slice(0, 6);
                if (_cmtMentionResults.length) {
                    _cmtMentionIdx = 0;
                    _cmtMentionActive = pid;
                    dd.innerHTML = _cmtMentionResults.map((u, i) => {
                        const av = fixImgUrl(u.avatar) || 'https://api.dicebear.com/7.x/avataaars/svg?seed=' + encodeURIComponent(u.display_id || '');
                        return '<div class="mention-item' + (i===0?' active':'') + '" onmousedown="event.preventDefault();selectCmtMention(' + i + ',\'' + pid + '\')">' +
                            '<div class="mention-av" style="background-image:url(' + av + ')"></div>' +
                            '<span>' + esc(u.nickname || '用户') + ' <span style="color:var(--text-3);font-size:11px;">@' + esc(u.display_id || '') + '</span></span>' +
                        '</div>';
                    }).join('');
                    dd.style.display = 'block';
                    return;
                }
            }
            _cmtMentionActive = null;
            dd.style.display = 'none';
        }

        function handleCmtKey(e, pid) {
            if (_cmtMentionActive !== pid) {
                if (e.key === 'Enter') { e.preventDefault(); sendComment(pid); }
                return;
            }
            const dd = document.getElementById('cmt-dd-' + pid);
            if (!dd) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                _cmtMentionIdx = Math.min(_cmtMentionIdx + 1, _cmtMentionResults.length - 1);
                updateMentionHighlight(dd);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                _cmtMentionIdx = Math.max(_cmtMentionIdx - 1, 0);
                updateMentionHighlight(dd);
            } else if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                selectCmtMention(_cmtMentionIdx, pid);
            } else if (e.key === 'Escape') {
                _cmtMentionActive = null;
                dd.style.display = 'none';
            }
        }

        function selectCmtMention(idx, pid) {
            const u = _cmtMentionResults[idx];
            if (!u) return;
            const inp = document.getElementById('ci-' + pid);
            if (!inp) return;
            const val = inp.value;
            const cursorPos = inp.selectionStart;
            const textBeforeCursor = val.substring(0, cursorPos);
            const atIdx = textBeforeCursor.lastIndexOf('@');
            const newVal = val.substring(0, atIdx) + '@' + u.display_id + ' ' + val.substring(cursorPos);
            inp.value = newVal;
            const dd = document.getElementById('cmt-dd-' + pid);
            if (dd) dd.style.display = 'none';
            _cmtMentionActive = null;
            const newPos = atIdx + u.display_id.length + 2;
            inp.setSelectionRange(newPos, newPos);
            inp.focus();
        }

        // ── MODAL ENGINE ──────────────────────────────────────────────────
        function openModal(id) {
            const ov = document.getElementById(id);
            if (!ov) return;
            clearTimeout(ov._closeTimer);
            ov.classList.remove('closing');
            ov.style.display = 'flex';
            ov.offsetHeight; // reflow
            ov.classList.add('opening');

            if (id === 'm-edit') {
                const me = users[curUser] || {};
                document.getElementById('edit-nick').value = me.nickname || curUser;
                document.getElementById('edit-did').value = me.display_id || '';
                document.getElementById('edit-bio').value = me.bio || '';
                dndOn = !!me.dnd;
                updateDNDUI();
            }
            if (id === 'm-pub') {
                // Default privacy settings
                const defPriv = getSetting('default_privacy');
                const privSel = document.getElementById('pub-priv');
                if (privSel && defPriv) privSel.value = defPriv;
                // Autosave draft
                if (getSetting('draft_auto_save') === 'true') {
                    const draft = localStorage.getItem(`YuNi_Draft_${curUser}`);
                    if (draft) document.getElementById('pub-txt').value = draft;
                }

            }
            if (id === 'm-block-list') renderBlockList();
        }

        function closeModal(id) {
            const ov = document.getElementById(id);
            if (!ov || ov.classList.contains('closing')) return;
            ov.classList.remove('opening');
            ov.classList.add('closing');
            if (id === 'm-pub') { clearShareContext(); _replyCtx = null; document.getElementById('pub-reply-indicator').style.display = 'none'; document.getElementById('pub-txt').placeholder = '写下这一刻…（输入 @ 可以提到好友）'; }
            ov._closeTimer = setTimeout(() => {
                ov.style.display = 'none';
                ov.classList.remove('closing');
                if (id === 'm-share') {
                    _shareTarget = null;
                    _shareSending = false;
                    updateShareConfirmButton();
                }
            }, 400);
        }

        // ── LIGHTBOX ──────────────────────────────────────────────────────
        function openLightbox(src) {
            document.getElementById('lb-img').src = fixImgUrl(src);
            document.getElementById('lightbox').classList.add('open');
        }

        // ── LOGOUT ───────────────────────────────────────────────────────
        async function doLogout() {
            if (window.__beforeUnload) {
                window.removeEventListener('beforeunload', window.__beforeUnload);
                window.__beforeUnload = null;
            }
            currentSettingsTab = null;
            _emailInfoCache = null;
            // Notify server to revoke session and clear presence immediately, then go to login.
            try {
                await fetch(`${API}/../auth/logout`, { method: 'GET', credentials: 'include', keepalive: true });
            } catch (e) {}
            localStorage.removeItem('YuNi_User');
            localStorage.removeItem('authToken');
            localStorage.removeItem('authUser');
            sessionStorage.removeItem('authToken');
            sessionStorage.removeItem('authUser');
            clearInterval(chatPollTimer);
            if (window.chatITV) { clearInterval(window.chatITV); window.chatITV = null; }
            if (_sseSrc) { _sseSrc.close(); _sseSrc = null; }
            if (_fallbackPoll) { clearInterval(_fallbackPoll); _fallbackPoll = null; }
            var p = window.location.protocol === 'file:';
            window.location.href = p ? '登录.html' : '/login';
        }

        // ── UTILS ─────────────────────────────────────────────────────────
        function esc(str) {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;')
                .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }

        function publicUserId(uid) {
            const user = users[uid] || {};
            const displayId = String(user.display_id || '').trim();
            return /^\d{8}$/.test(displayId) ? displayId : '—';
        }

        function publicText(value) {
            return String(value || '').replace(/@([A-Za-z0-9_.-]+)/g, (match, reference) => {
                if (!users[reference]) return match;
                const displayId = publicUserId(reference);
                return displayId === '—' ? '@用户' : `@${displayId}`;
            });
        }

        function fixImgUrl(url) {
            if (!url) return '';
            if (url.startsWith('/')) return url;
            // Keep full remote server URL (e.g. PythonAnywhere); local dev address extracts path
            if (url.startsWith('https://') || url.startsWith('http://')) {
                try {
                    const u = new URL(url);
                    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return u.pathname;
                    return url; // External server keeps full URL for cross-origin loading
                } catch(e) { return url; }
            }
            return url;
        }

        function fmtTime(ts) {
            if (!ts) return '';
            const d = new Date(ts * 1000);
            const now = Date.now();
            const diff = (now - ts * 1000) / 1000;
            if (diff < 60) return '刚刚';
            if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
            if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
            return `${d.getMonth() + 1}月${d.getDate()}日`;
        }

        const _REGIONS = ['北京','上海','广东','浙江','江苏','四川','湖北','湖南','福建','山东','河南','河北','辽宁','陕西','重庆','云南','安徽','广西','贵州','山西','黑龙江','吉林','内蒙古','海南','西藏','甘肃','青海','宁夏','新疆','天津','江西','香港','澳门','台湾'];
        function getIPRegion(uid) {
            let h = 0;
            for (let i = 0; i < uid.length; i++) { h = ((h << 5) - h) + uid.charCodeAt(i); h |= 0; }
            return _REGIONS[Math.abs(h) % _REGIONS.length];
        }

        function toast(msg, type = '', dur = 3000) {
            // Desktop notifications
            if (getSetting('desktop_notify') === 'true' && 'Notification' in window && Notification.permission === 'granted') {
                try {
                    const preview = getSetting('notify_preview') === 'true' ? msg : '你有新的通知';
                    new Notification('屿你 YuNi', { body: preview, icon: 'https://api.dicebear.com/7.x/avataaars/svg?seed=YuNi' });
                } catch(e) {}
            }
            // Haptic feedback
            if (getSetting('haptic_feedback') === 'true' && navigator.vibrate) {
                try { navigator.vibrate(type === 'error' ? [50,30,50] : 15); } catch(e) {}
            }
            // DND check
            if (getSetting('notify_dnd_mode') !== 'off') {
                const dndMode = getSetting('notify_dnd_mode');
                if (dndMode === 'always') return;
                if (dndMode === 'night') {
                    const h = new Date().getHours();
                    const dndStart = parseInt((getSetting('dnd_start')||'22:00').split(':')[0]) || 22;
                    const dndEnd = parseInt((getSetting('dnd_end')||'08:00').split(':')[0]) || 8;
                    if (h >= dndStart || h < dndEnd) return;
                }
                if (dndMode === 'smart') {
                    if (labState.dnd) return;
                }
            }
            const root = document.getElementById('toast-root');
            const el = document.createElement('div');
            el.className = `toast ${type}`;
            el.textContent = msg;
            root.appendChild(el);
            setTimeout(() => {
                el.classList.add('leaving');
                setTimeout(() => el.remove(), 400);
            }, dur);
        }

        // ═════════════════════════════════════════════════════════════════
        // Main panel built-in Chat (object literal) -- connects to /api/chat/* list + /api/msgs/thread and /api/msgs/send/v2
        // ═════════════════════════════════════════════════════════════════
        const Chat = {
            me: null,
            target: null,
            groupTarget: null,
            friends: [],
            conversations: [],
            groups: [],
            threadCache: new Map(),
            _syncSequence: 0,
            _inputBound: false,
            _contactLoad: null,
            _pendingMessages: new Map(),
            _cacheDirectThread(box, uid = this.target) {
                if (!box || !uid || box.classList.contains('group-thread')) return;
                this.threadCache.set(uid, {
                    html: box.innerHTML,
                    hash: box.getAttribute('data-hash') || '',
                    scrollTop: box.scrollTop
                });
            },
            _showDirectThread(box, uid) {
                const cached = uid ? this.threadCache.get(uid) : null;
                box.classList.remove('group-thread');
                box.classList.remove('conversation-entering');
                box.classList.add('conversation-switching');
                if (cached) {
                    box.innerHTML = cached.html;
                    if (cached.hash) box.setAttribute('data-hash', cached.hash);
                    else box.removeAttribute('data-hash');
                    box.scrollTop = cached.scrollTop || box.scrollHeight;
                } else {
                    box.removeAttribute('data-hash');
                    box.innerHTML = '<div class="chat-thread-loading" aria-label="正在加载消息"><span></span><span></span><span></span></div>';
                }
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    box.classList.remove('conversation-switching');
                    box.classList.add('conversation-entering');
                    setTimeout(() => box.classList.remove('conversation-entering'), 320);
                }));
            },
            async init() {
                this.me = curUser;
                if (!document.getElementById('contact-list')) return;
                const inp = document.getElementById('chat-input');
                if (inp && !this._inputBound) {
                    this._inputBound = true;
                    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') Chat.send(); });
                }
                const box = document.getElementById('chat-messages-box');
                if (box && !this.target && !this.groupTarget) {
                    box.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-3);font-size:14px;"></div>';
                }
                // Ensure back button hidden on mobile init
                if (window.__IS_MOBILE__) {
                    const backBtn = document.getElementById('chat-back-btn');
                    if (backBtn) backBtn.style.display = 'none';
                }
                await this.loadContacts();
            },
            async loadContacts() {
                if (!this.me) return;
                if (this._contactLoad) return this._contactLoad;
                this._contactLoad = (async () => {
                try {
                    const [fr, cr, gr] = await Promise.all([
                        fetch(`${API}/chat/friends?uid=${encodeURIComponent(this.me)}`),
                        fetch(`${API}/chat/conversations?uid=${encodeURIComponent(this.me)}`),
                        fetch(`${API}/groups?uid=${encodeURIComponent(this.me)}`)
                    ]);
                    const fd = await fr.json();
                    const cd = await cr.json();
                    const gd = await gr.json();
                    this.friends = fd.friends || [];
                    this.conversations = cd.conversations || [];
                    this.groups = Array.isArray(gd) ? gd : [];
                    this.groups.forEach(group => { myGroups[group.id] = group; });
                } catch (e) {
                    console.error('[Chat] loadContacts', e);
                    this.friends = [];
                    this.conversations = [];
                    this.groups = [];
                }
                this._renderSidebar();
                })();
                try { await this._contactLoad; } finally { this._contactLoad = null; }
            },
            updateConversation(uid, patch) {
                if (!uid) return;
                let conv = this.conversations.find(item => item.other_uid === uid);
                if (!conv) {
                    const friend = this.friends.find(item => item.uid === uid) || {};
                    conv = { other_uid: uid, other_nickname: friend.nickname || uid, other_avatar: friend.avatar || '' };
                    this.conversations.push(conv);
                }
                Object.entries(patch || {}).forEach(([key, value]) => {
                    if (value !== undefined) conv[key] = value;
                });
                this._renderSidebar();
            },
            receive(entry) {
                if (!entry || !entry.id) return;
                const other = entry.from === this.me ? entry.to : entry.from;
                this.updateConversation(other, {
                    last_msg: entry.recalled ? '[消息已撤回]' : (entry.type === 'image' ? '[图片]' : (entry.text || '')),
                    timestamp: Number(entry.time || Date.now() / 1000),
                    unread: entry.from === this.me || this.target === other ? 0 : undefined
                });
                if (this.target !== other) return;
                const box = document.getElementById('chat-messages-box');
                if (!box) return;
                const existingRow = box.querySelector(`.msg-row[data-id="${CSS.escape(entry.id)}"]`);
                if (existingRow) {
                    const bubble = existingRow.querySelector('.msg-bubble');
                    if (bubble && (entry.recalled || (entry.type === 'image' && entry.file))) {
                        bubble.innerHTML = this._renderMsgContent(entry);
                    }
                    if (entry.recalled) existingRow.querySelector('.msg-recall-btn')?.remove();
                    return;
                }
                const pending = entry.client_id ? box.querySelector(`.msg-row[data-client-id="${CSS.escape(entry.client_id)}"]`) : null;
                if (pending) {
                    pending.dataset.id = entry.id;
                    pending.classList.remove('is-pending');
                    const bubble = pending.querySelector('.msg-bubble');
                    if (bubble) bubble.innerHTML = this._renderMsgContent(entry);
                    const localPreview = pending.dataset.previewUrl;
                    if (localPreview) {
                        URL.revokeObjectURL(localPreview);
                        delete pending.dataset.previewUrl;
                    }
                    const timeEl = pending.querySelector('.msg-time');
                    if (timeEl) timeEl.textContent = fmtTime(entry.time || Date.now() / 1000);
                    pending.insertAdjacentHTML('beforeend', this._renderRecallControl(entry, false));
                    return;
                }
                const mine = entry.from === this.me;
                const el = document.createElement('div');
                el.className = 'msg-row' + (mine ? ' mine' : '') + ' msg-fly-in';
                el.dataset.id = entry.id;
                el.innerHTML = `<div class="msg-bubble">${this._renderMsgContent(entry)}</div><div class="msg-time">${fmtTime(entry.time || Date.now() / 1000)}</div>${this._renderRecallControl(entry, false)}`;
                box.appendChild(el); box.scrollTop = box.scrollHeight;
            },
            updateGroupConversation(entry) {
                const group = this.groups.find(item => item.id === entry.gid);
                if (!group) return;
                group.last_msg = entry.recalled ? '[消息已撤回]' : (entry.type === 'image' ? '[图片]' : (entry.text || '[新消息]'));
                group.last_msg_time = Number(entry.time || Date.now() / 1000);
                this._renderSidebar();
            },
            receiveGroup(entry) {
                if (!entry || !entry.id) return;
                this.updateGroupConversation(entry);
                if (this.groupTarget !== entry.gid) return;
                const box = document.getElementById('chat-messages-box');
                if (!box) return;
                const existingRow = box.querySelector(`.msg-row[data-id="${CSS.escape(entry.id)}"]`);
                if (existingRow) {
                    const bubble = existingRow.querySelector('.msg-bubble');
                    if (bubble && (entry.recalled || (entry.type === 'image' && entry.file))) {
                        bubble.innerHTML = this._renderMsgContent(entry);
                    }
                    if (entry.recalled) existingRow.querySelector('.msg-recall-btn')?.remove();
                    return;
                }
                const pending = entry.client_id ? box.querySelector(`.msg-row[data-client-id="${CSS.escape(entry.client_id)}"]`) : null;
                if (pending) {
                    pending.dataset.id = entry.id;
                    pending.classList.remove('is-pending');
                    const bubble = pending.querySelector('.msg-bubble');
                    if (bubble) bubble.innerHTML = this._renderMsgContent(entry);
                    const localPreview = pending.dataset.previewUrl;
                    if (localPreview) {
                        URL.revokeObjectURL(localPreview);
                        delete pending.dataset.previewUrl;
                    }
                    pending.querySelector('.msg-time').textContent = fmtTime(entry.time || Date.now() / 1000);
                    pending.insertAdjacentHTML('beforeend', this._renderRecallControl(entry, true));
                    return;
                }
                const mine = entry.uid === this.me;
                const sender = users[entry.uid] || {};
                const el = document.createElement('div');
                el.className = `msg-row group-msg-row${mine ? ' mine' : ''} msg-fly-in`;
                el.dataset.id = entry.id;
                el.innerHTML = `${mine ? '' : `<div class="group-message-sender"><span>${esc(sender.nickname || '用户')}</span><small>ID ${esc(publicUserId(entry.uid))}</small></div>`}<div class="msg-bubble">${this._renderMsgContent(entry)}</div><div class="msg-time">${fmtTime(entry.time || Date.now() / 1000)}</div>`;
                box.appendChild(el); box.scrollTop = box.scrollHeight;
            },
            _renderSidebar() {
                const listEl = document.getElementById('contact-list');
                if (!listEl) return;
                const now_ts = Date.now() / 1000;
                const getOnlineInfo = (uid) => {
                    const u = users[uid];
                    if (!u || !u.last_seen) return { online: false, text: '离线' };
                    const diff = now_ts - u.last_seen;
                    if (diff < 300) return { online: true, text: '在线' };
                    if (diff < 3600) return { online: false, text: Math.floor(diff / 60) + '分钟前在线' };
                    if (diff < 86400) return { online: false, text: Math.floor(diff / 3600) + '小时前在线' };
                    return { online: false, text: '离线' };
                };
                const friendUids = new Set((this.friends || []).map(f => f.uid));
                const conversationsByUid = new Map(
                    (this.conversations || [])
                        .filter(c => friendUids.has(c.other_uid))
                        .map(c => [c.other_uid, c])
                );
                const rows = [];
                (this.conversations || []).forEach(c => {
                    if (!friendUids.has(c.other_uid)) return;
                    rows.push({
                        kind: 'dm', id: c.other_uid,
                        name: c.other_nickname || c.other_uid,
                        preview: c.last_msg || '', unread: c.unread || 0,
                        avatar: c.other_avatar, time: Number(c.timestamp || 0), spark: c.spark || 'hidden', sparkCount: c.spark_count || 0
                    });
                });
                (this.friends || []).forEach(f => {
                    if (conversationsByUid.has(f.uid)) return;
                    rows.push({
                        kind: 'dm', id: f.uid, name: f.nickname || f.uid,
                        preview: '点击发送第一条消息', unread: 0,
                        avatar: f.avatar, time: 0
                    });
                });
                (this.groups || []).forEach(group => rows.push({
                    kind: 'group', id: group.id, name: group.name,
                    preview: group.last_msg || `${group.member_count || (group.members || []).length} 位成员`,
                    unread: 0, avatar: group.avatar,
                    displayId: group.display_id || '', time: Number(group.last_msg_time || 0)
                }));
                rows.sort((a, b) => b.time - a.time || a.name.localeCompare(b.name, 'zh-CN'));

                const existing = new Map(
                    [...listEl.querySelectorAll('.conv-item[data-conversation-key]')]
                        .map(el => [el.dataset.conversationKey, el])
                );
                const targetKeys = new Set(rows.map(row => `${row.kind}:${row.id}`));
                [...listEl.children].forEach(el => {
                    if (!el.classList.contains('conv-item') || !el.dataset.conversationKey) el.remove();
                });

                rows.forEach((row, rowIndex) => {
                    const key = `${row.kind}:${row.id}`;
                    let item = existing.get(key);
                    const isGroup = row.kind === 'group';
                    const online = isGroup ? null : getOnlineInfo(row.id);
                    const avatar = fixImgUrl(row.avatar) || (isGroup
                        ? `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(row.id)}`
                        : `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(row.id)}`);
                    if (!item) {
                        item = document.createElement('button');
                        item.type = 'button';
                        item.className = 'conv-item conversation-enter';
                        item.dataset.conversationKey = key;
                        item.innerHTML = `<span class="conv-avatar-wrap"><span class="conv-avatar"></span><span class="conv-presence"></span><span class="conv-unread"></span></span><span class="conv-copy"><strong></strong><small></small></span><span class="conv-spark" aria-label="连续互发火花"></span>`;
                        item.addEventListener('animationend', () => item.classList.remove('conversation-enter'), { once: true });
                    }
                    item.dataset.uid = isGroup ? '' : row.id;
                    item.dataset.gid = isGroup ? row.id : '';
                    item.classList.toggle('group-conv-item', isGroup);
                    item.classList.toggle('active', isGroup ? this.groupTarget === row.id : this.target === row.id);
                    item.onclick = () => isGroup ? this.pickGroup(row.id) : this.pick(row.id);
                    const avatarEl = item.querySelector('.conv-avatar');
                    avatarEl.classList.toggle('group-conv-avatar', isGroup);
                    if (item.dataset.avatarUrl !== avatar) {
                        avatarEl.style.backgroundImage = `url("${String(avatar).replace(/"/g, '\\"')}")`;
                        item.dataset.avatarUrl = avatar;
                    }
                    const presence = item.querySelector('.conv-presence');
                    presence.hidden = isGroup;
                    if (online) presence.classList.toggle('online', online.online);
                    const badge = item.querySelector('.conv-unread');
                    badge.hidden = !row.unread;
                    badge.textContent = row.unread > 99 ? '99+' : String(row.unread || '');
                    const spark = item.querySelector('.conv-spark');
                    if (spark) {
                        spark.className = `conv-spark ${row.spark || 'hidden'}`;
                        spark.textContent = row.spark && row.spark !== 'hidden'
                            ? `✦ 续火花 ${Math.max(1, Number(row.sparkCount || 1))} 天`
                            : '';
                    }
                    item.querySelector('.conv-copy strong').textContent = row.name;
                    item.querySelector('.conv-copy small').textContent = isGroup
                        ? `${row.preview} · 群号 ${row.displayId}`
                        : (row.preview || online.text);
                    const currentAtPosition = listEl.children[rowIndex] || null;
                    if (currentAtPosition !== item) listEl.insertBefore(item, currentAtPosition);
                });
                existing.forEach((item, key) => { if (!targetKeys.has(key)) item.remove(); });
                if (!rows.length) {
                    listEl.innerHTML = '<div class="contact-empty">暂无会话<br><span>添加好友或建立群聊后会显示在这里</span></div>';
                }
            },
            pick(uid) {
                const prevTarget = this.target;
                const box = document.getElementById('chat-messages-box');
                if (prevTarget && box) this._cacheDirectThread(box, prevTarget);
                this.target = uid;
                this.groupTarget = null;
                activeGroupId = null;
                activeChatUser = uid;
                clearInterval(chatPollTimer);
                chatPollTimer = null;
                // Mobile: after picking contact hide sidebar, show chat panel
                const container = document.querySelector('.chat-container');
                const backBtn = document.getElementById('chat-back-btn');
                const isMobile = window.matchMedia('(max-width: 768px)').matches;
                if (container) {
                    container.classList.remove('hub-open');
                    if (uid) {
                        container.classList.add('in-conversation');
                        if (isMobile && backBtn) backBtn.style.display = 'flex';
                    } else {
                        container.classList.remove('in-conversation');
                        if (isMobile && backBtn) backBtn.style.display = 'none';
                    }
                }
                // Clear old messages before switching contact to avoid mixing threads
                if (box && uid !== prevTarget) {
                    this._showDirectThread(box, uid);
                }
                this._renderSidebar();
                this._updateHeader();
                this.sync();
                if (uid) {
                    if (!window.chatITV) window.chatITV = setInterval(() => this.sync(), 2000);
                } else {
                    if (window.chatITV) { clearInterval(window.chatITV); window.chatITV = null; }
                }
                const inp = document.getElementById('chat-input');
                if (inp && uid && !window.matchMedia('(max-width: 768px)').matches) {
                    setTimeout(() => inp.focus(), 80);
                }
            },
            pickGroup(gid) {
                const previous = this.groupTarget;
                const directTarget = this.target;
                const box = document.getElementById('chat-messages-box');
                if (directTarget && box) this._cacheDirectThread(box, directTarget);
                this.target = null;
                this.groupTarget = gid;
                activeChatUser = null;
                activeGroupId = gid;
                const container = document.querySelector('.chat-container');
                const backBtn = document.getElementById('chat-back-btn');
                const isMobile = window.matchMedia('(max-width: 768px)').matches;
                if (container) {
                    container.classList.remove('hub-open');
                    container.classList.toggle('in-conversation', Boolean(gid));
                }
                if (isMobile && backBtn) backBtn.style.display = gid ? 'flex' : 'none';
                if (box && previous !== gid) {
                    box.innerHTML = '';
                    box.removeAttribute('data-hash');
                    box.classList.add('switching');
                    setTimeout(() => box.classList.remove('switching'), 300);
                }
                this._renderSidebar();
                this._updateHeader();
                this.sync();
                if (!window.chatITV) window.chatITV = setInterval(() => this.sync(), 2000);
            },
            goBack() {
                if (this.groupTarget) {
                    this.groupTarget = null;
                    activeGroupId = null;
                    if (window.chatITV) { clearInterval(window.chatITV); window.chatITV = null; }
                    const container = document.querySelector('.chat-container');
                    if (container) container.classList.remove('in-conversation');
                    this._renderSidebar();
                    this._updateHeader();
                } else {
                    this.pick(null);
                }
                const mobilePanel = document.getElementById('chat-main-panel');
                if (mobilePanel) {
                    const box = document.getElementById('chat-messages-box');
                    if (box) box.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-3);font-size:14px;"></div>';
                }
            },
            _updateHeader() {
                const header = document.getElementById('chat-panel-header');
                const av = document.getElementById('chat-panel-av');
                const name = document.getElementById('chat-panel-name');
                const actions = document.getElementById('chat-panel-actions');
                if (!header || !av || !name || !actions) return;
                if (this.groupTarget) {
                    const group = this.groups.find(item => item.id === this.groupTarget) || myGroups[this.groupTarget];
                    if (!group) {
                        header.style.display = 'none';
                        return;
                    }
                    const avatar = fixImgUrl(group.avatar) || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(group.id)}`;
                    const muted = ((users[curUser] || {}).muted_groups || []).includes(group.id);
                    const isOwner = group.owner === curUser;
                    av.style.backgroundImage = `url(${avatar})`;
                    name.innerHTML = `<span>${esc(group.name)}</span><small class="chat-header-id">群号 ${esc(group.display_id || '')}</small>`;
                    actions.innerHTML = `<div style="position:relative;display:inline-block;">
                        <button class="btn-sm ghost trio-menu-trigger" id="trio-menu-trigger" onclick="toggleTrioMenu()" aria-label="群聊设置" aria-expanded="false">≡</button>
                        <div class="trio-menu" id="trio-menu">
                            <div class="trio-item" onclick="toggleGroupMute()">${muted ? '恢复群聊提醒' : '消息免打扰'}</div>
                            ${isOwner
                                ? `<div class="trio-item danger" onclick="dissolveOwnedGroup('${group.id}')">解散群聊</div>`
                                : `<div class="trio-item danger" onclick="leaveGroup('${group.id}')">退出群聊</div>`}
                        </div>
                    </div>`;
                    const input = document.getElementById('chat-input');
                    if (input) input.placeholder = '发送群消息…';
                    header.style.display = 'flex';
                    return;
                }
                if (!this.target) {
                    header.style.display = 'none';
                    return;
                }
                const u = users[this.target] || {};
                const avUrl = fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(this.target)}`;
                const nick = u.nickname || this.target;
                av.style.backgroundImage = `url(${avUrl})`;
                name.textContent = nick;
                const isFriend = (myFriends.list || []).includes(this.target);
                const remark = (users[curUser] || {}).remarks || {};
                const remarkName = remark[this.target] || '';
                if (remarkName) name.textContent = remarkName + ' (' + nick + ')';
                const input = document.getElementById('chat-input');
                if (input) input.placeholder = '发送私信…';
                actions.innerHTML = (isFriend
                    ? `<button class="btn-sm danger" onclick="doBlock('${this.target}');Chat.pick(null);">屏蔽</button>`
                    : `<button class="btn-sm primary" onclick="sendFriendReq('${this.target}')">＋ 添加好友</button>`) +
                    `<div style="position:relative;display:inline-block;">
                <button class="btn-sm ghost trio-menu-trigger" id="trio-menu-trigger" onclick="toggleTrioMenu()" aria-label="聊天设置" aria-expanded="false">≡</button>
                <div class="trio-menu" id="trio-menu">
                    <div class="trio-item" onclick="toggleMuteConv('${this.target}')"> 消息免打扰</div>
                    <div class="trio-item" onclick="setRemark('${this.target}')"> 设置备注</div>
                    ${isFriend ? `<div class="trio-item" style="color:var(--red)" onclick="removeFriend('${this.target}')"> 解除好友</div>` : ''}
                </div>
            </div>`;
                header.style.display = 'flex';
            },
            // Render single message HTML (content only, without .msg-row container)
            _renderRecallControl(m, isGroup) {
                const sender = isGroup ? m.uid : m.from;
                const age = Date.now() / 1000 - Number(m.time || 0);
                if (sender !== this.me || m.recalled || !m.id || age > 120) return '';
                return `<button type="button" class="msg-recall-btn" onclick="Chat.recallMessage(event,'${esc(m.id)}',${isGroup ? 'true' : 'false'})">撤回</button>`;
            },
            async recallMessage(event, messageId, isGroup) {
                event?.stopPropagation();
                const endpoint = isGroup ? `${API}/groups/msg/recall` : `${API}/msgs/recall`;
                const body = isGroup ? { gid: this.groupTarget, msg_id: messageId } : { msg_id: messageId };
                try {
                    const response = await fetch(endpoint, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body)
                    });
                    const data = await response.json();
                    if (!response.ok || data.status !== 'success') throw new Error(data.msg || '撤回失败');
                    const entry = Object.assign({}, data.msg || {}, isGroup ? { gid: this.groupTarget } : {});
                    if (isGroup) this.receiveGroup(entry);
                    else this.receive(entry);
                    toast('消息已撤回', 'success');
                } catch (error) {
                    toast(error.message || '撤回失败', 'error');
                }
            },
            _renderMsgContent(m) {
                if (m.type === 'image' && !m.recalled) {
                    if (m.file) return `<img src="${esc(fixImgUrl(m.file))}" class="chat-message-image" alt="聊天图片" decoding="async" onload="this.classList.add('is-loaded')" onclick="openLightbox(this.src)">`;
                    return m.image_expired ? '[图片已过期]' : '[图片]';
                }
                if (m.recalled) return '<span style="opacity:0.5;font-style:italic;">[消息已撤回]</span>';
                if (m.type === 'image') return m.file ? `<img src="${esc(m.file)}" style="max-width:200px;border-radius:12px;cursor:pointer;" onclick="openLightbox('${esc(m.file)}')">` : '[图片]';
                if (m.type === 'audio' || m.type === 'voice') return m.file ? `<audio controls src="${esc(m.file)}" style="max-width:180px;"></audio>` : '[语音]';
                if (m.type === 'share') {
                    const refPost = m.ref ? allPosts.find(ap => ap.id === m.ref) : null;
                    if (refPost) {
                        const refAuthor = users[refPost.author] || {};
                        const refAv = fixImgUrl(refAuthor.avatar) || '';
                        const refNick = refAuthor.nickname || refPost.author || '未知用户';
                        const refPreview = (refPost.content || '').slice(0, 80) + ((refPost.content || '').length > 80 ? '…' : '');
                        const refImg = refPost.image ? `<img src="${esc(refPost.image)}" style="max-width:120px;max-height:80px;border-radius:8px;margin-top:4px;">` : '';
                        return `<div class="share-preview" onclick="goView('explore',document.querySelector('[data-view=explore]'));setTimeout(()=>{const el=document.querySelector('[data-pid=\\'${m.ref}\\']');if(el)el.scrollIntoView({behavior:'smooth'});},300)" style="cursor:pointer;background:var(--glass);border:1px solid var(--glass-border);border-radius:12px;padding:10px;max-width:220px;">
                            <div style="font-size:11px;color:var(--text-3);margin-bottom:4px;"> 分享的帖子</div>
                            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                                ${refAv ? `<img src="${esc(refAv)}" style="width:20px;height:20px;border-radius:50%;">` : ''}
                                <span style="font-size:12px;font-weight:700;">${esc(refNick)}</span>
                            </div>
                            <div style="font-size:13px;color:var(--text);line-height:1.4;">${esc(refPreview)}</div>
                            ${refImg}
                        </div>`;
                    }
                    return '<div style="opacity:0.5;font-size:12px;font-style:italic;"> [分享的帖子已被删除]</div>';
                }
                return esc(m.text || '');
            },
            _renderReadStatus(m, latestMineId) {
                if (m.from !== this.me || m.id !== latestMineId || m.read_receipt_enabled === false) return '';
                return `<span class="msg-read-status ${m.read ? 'is-read' : ''}">${m.read ? '✓ 已读' : '未读'}</span>`;
            },
            async _syncGroup() {
                const box = document.getElementById('chat-messages-box');
                if (!box || !this.groupTarget) return;
                try {
                    const response = await fetch(`${API}/groups/msg?gid=${encodeURIComponent(this.groupTarget)}`);
                    const raw = await response.json();
                    if (!response.ok || !Array.isArray(raw)) throw new Error(raw.msg || '群消息加载失败');
                    const last = raw[raw.length - 1] || {};
                    const hash = `group:${this.groupTarget}:${raw.length}:${last.id || ''}:${last.text || ''}:${last.file || ''}:${last.recalled ? 1 : 0}`;
                    if (box.dataset.hash === hash) return;
                    box.dataset.hash = hash;
                    box.classList.add('group-thread');
                    if (!raw.length) {
                        box.innerHTML = '<div class="chat-thread-empty">暂无消息，来打个招呼吧</div>';
                        return;
                    }
                    box.innerHTML = raw.map(message => {
                        const sender = users[message.uid] || {};
                        const mine = message.uid === this.me;
                        const senderId = publicUserId(message.uid);
                        return `<div class="msg-row group-msg-row${mine ? ' mine' : ''}" data-id="${esc(message.id || '')}">
                            ${mine ? '' : `<div class="group-message-sender"><span>${esc(sender.nickname || '用户')}</span><small>ID ${esc(senderId)}</small></div>`}
                            <div class="msg-bubble">${this._renderMsgContent(message)}</div>
                            <div class="msg-time">${fmtTime(message.time || '')}</div>
                            ${this._renderRecallControl(message, true)}
                        </div>`;
                    }).join('');
                    box.scrollTop = box.scrollHeight;
                } catch (error) {
                    box.innerHTML = `<button class="chat-thread-error" type="button" onclick="Chat.sync()">${esc(error.message || '群消息加载失败，点击重试')}</button>`;
                }
            },
            async sync() {
                const box = document.getElementById('chat-messages-box');
                if (!box) return;
                if (this.groupTarget) {
                    await this._syncGroup();
                    return;
                }
                box.classList.remove('group-thread');
                if (!this.target) {
                    box.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text-3);font-size:14px;"></div>';
                    box.removeAttribute('data-hash');
                    return;
                }
                const target = this.target;
                const syncSequence = ++this._syncSequence;
                try {
                    const r = await fetch(`${API}/msgs/thread?a=${encodeURIComponent(this.me)}&b=${encodeURIComponent(target)}`);
                    const raw = await r.json();
                    if (target !== this.target || syncSequence !== this._syncSequence) return;
                    const msgs = Array.isArray(raw) ? raw : [];
                    const latestMine = [...msgs].reverse().find(m => m.from === this.me);
                    const latestMineId = latestMine ? latestMine.id : null;
                    // Stronger hash: include last message recalled/read state so recall/read refreshes
                    const last = msgs[msgs.length - 1] || {};
                    const receiptHash = msgs
                        .filter(m => m.from === this.me)
                        .map(m => `${m.id || ''}:${m.read ? 1 : 0}:${m.read_receipt_enabled === false ? 0 : 1}`)
                        .join(',');
                    const newHash = msgs.length + '|' + (last.id || '') + '|' + (last.text || '') + '|' + (last.recalled ? '1' : '0') + '|' + receiptHash;
                    if (box.getAttribute('data-hash') === newHash) return;
                    box.setAttribute('data-hash', newHash);
                    if (msgs.length === 0) {
                        box.innerHTML = '<div style="padding:60px;text-align:center;color:var(--text-3);font-size:14px;line-height:1.8;"><br>暂无消息，发送第一条私信吧</div>';
                        this._cacheDirectThread(box, target);
                        return;
                    }
                    // Incremental append: existing messages untouched, only append new
                    const existingIds = new Set();
                    box.querySelectorAll('.msg-row[data-id]').forEach(el => existingIds.add(el.dataset.id));
                    // Also update recalled message bubble content
                    box.querySelectorAll('.msg-row[data-id]').forEach(el => {
                        const mid = el.dataset.id;
                        const serverMsg = msgs.find(m => m.id === mid);
                        const contentBubble = el.querySelector('.msg-bubble');
                        if (serverMsg && serverMsg.type === 'image' && serverMsg.file && !serverMsg.recalled && contentBubble) {
                            contentBubble.innerHTML = this._renderMsgContent(serverMsg);
                        }
                        if (serverMsg && serverMsg.recalled) {
                            const bubble = el.querySelector('.msg-bubble');
                            if (bubble && !bubble.textContent.includes('[消息已撤回]')) {
                                bubble.innerHTML = '<span style="opacity:0.5;font-style:italic;">[消息已撤回]</span>';
                            }
                        }
                        if (serverMsg) {
                            const timeEl = el.querySelector('.msg-time');
                            const status = this._renderReadStatus(serverMsg, latestMineId);
                            if (timeEl) {
                                const ts = serverMsg.time || serverMsg.created_at || '';
                                timeEl.innerHTML = `${status}${ts ? fmtTime(ts) : ''}`;
                            }
                        }
                    });
                    let hasNew = false;
                    msgs.forEach(m => {
                        if (!m.id || existingIds.has(m.id)) return;
                        hasNew = true;
                        const mine = m.from === this.me;
                        const ts = m.time || m.created_at || '';
                        const el = document.createElement('div');
                        el.className = 'msg-row' + (mine ? ' mine' : '');
                        el.dataset.id = m.id;
                        el.innerHTML = `<div class="msg-bubble">${this._renderMsgContent(m)}</div>${ts ? `<div class="msg-time">${this._renderReadStatus(m, latestMineId)}${fmtTime(ts)}</div>` : ''}${this._renderRecallControl(m, false)}`;
                        box.appendChild(el);
                    });
                    if (hasNew) box.scrollTop = box.scrollHeight;
                    this._cacheDirectThread(box, target);
                } catch (e) {
                    if (target === this.target) {
                        box.innerHTML = '<button class="chat-thread-error" type="button" onclick="Chat.sync()">消息加载失败，点击重试</button>';
                    }
                    console.error('[Chat] sync error', e);
                }
            },
            async send() {
                if (this.groupTarget) {
                    const input = document.getElementById('chat-input');
                    const text = (input?.value || '').trim();
                    if (!text) { toast('请输入消息内容', 'error'); return; }
                    const gid = this.groupTarget;
                    const clientId = 'g_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
                    input.value = '';
                    const box = document.getElementById('chat-messages-box');
                    const optimistic = document.createElement('div');
                    optimistic.className = 'msg-row group-msg-row mine msg-fly-in is-pending';
                    optimistic.dataset.clientId = clientId;
                    optimistic.innerHTML = `<div class="msg-bubble">${esc(text)}</div><div class="msg-time">发送中</div>`;
                    if (box) { if (!box.querySelector('.msg-row')) box.innerHTML = ''; box.appendChild(optimistic); box.scrollTop = box.scrollHeight; }
                    optimistic.addEventListener('animationend', () => optimistic.classList.remove('msg-fly-in'), { once: true });
                    this.updateGroupConversation({ gid, text, time: Date.now() / 1000 });
                    try {
                        const response = await fetch(`${API}/groups/msg`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ gid, text, client_id: clientId })
                        });
                        const data = await response.json();
                        if (!response.ok || data.status !== 'success') throw new Error(data.msg || '发送失败');
                        this.receiveGroup(Object.assign({ gid }, data.msg));
                    } catch (error) {
                        optimistic.classList.add('is-failed');
                        optimistic.querySelector('.msg-time').textContent = '发送失败';
                        input.value = text;
                        toast(error.message || '发送失败', 'error');
                    }
                    return;
                }
                if (!this.target) {
                    toast('请先在左侧选择一个联系人', 'error');
                    return;
                }
                const isFriend = (myFriends.list || []).includes(this.target);
                if (!isFriend) {
                    toast('只能给好友发送私信', 'error');
                    return;
                }
                const i = document.getElementById('chat-input');
                if (!i) return;
                const text = i.value.trim();
                if (!text) {
                    toast('请输入消息内容', 'error');
                    return;
                }
                i.value = '';
                const target = this.target;
                const clientId = 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
                // Handle message quoting: carry quotingMsgId, clear quote state after send
                const quoteId = quotingMsgId || '';
                const quoteText = quotingMsgText || '';
                if (quoteId) { i.placeholder = '发送私信…'; quotingMsgId = ''; quotingMsgText = ''; }
                const box = document.getElementById('chat-messages-box');
                const optimistic = document.createElement('div');
                optimistic.className = 'msg-row mine msg-fly-in is-pending';
                optimistic.dataset.clientId = clientId;
                optimistic.innerHTML = `<div class="msg-bubble">${esc(text)}</div><div class="msg-time">发送中</div>`;
                if (box) { if (!box.querySelector('.msg-row')) box.innerHTML = ''; box.appendChild(optimistic); box.scrollTop = box.scrollHeight; }
                optimistic.addEventListener('animationend', () => optimistic.classList.remove('msg-fly-in'), { once: true });
                this.updateConversation(target, { last_msg: text, timestamp: Date.now() / 1000, unread: 0 });
                try {
                    const body = { from: this.me, to: target, text, type: 'text', client_id: clientId };
                    if (quoteId) body.ref = quoteId;
                    const r = await fetch(`${API}/msgs/send`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body)
                    });
                    const d = await r.json();
                    if (d.status === 'error') {
                        toast(d.msg || '发送失败', 'error');
                        optimistic.classList.add('is-failed');
                        optimistic.querySelector('.msg-time').textContent = '发送失败';
                        i.value = text; // Restore input
                        // Restore quote state
                        if (quoteId) { quotingMsgId = quoteId; quotingMsgText = quoteText; i.placeholder = `引用: ${quotingMsgText}...`; }
                        return;
                    }
                    // Incrementally append own message (no full refresh, avoids interrupting animations)
                    if (d.msg) this.receive(d.msg);
                } catch (e) {
                    toast('发送失败，请检查网络连接', 'error');
                    optimistic.classList.add('is-failed');
                    optimistic.querySelector('.msg-time').textContent = '发送失败';
                    i.value = text; // Restore input
                    if (quoteId) { quotingMsgId = quoteId; quotingMsgText = quoteText; i.placeholder = `引用: ${quotingMsgText}...`; }
                    return;
                }
                // Only update sidebar (already incremental), do not refetch whole thread
                this._cacheDirectThread(box, target);
            },
            async sendImage() {
                if (!this.target && !this.groupTarget) { toast('请先选择会话', 'error'); return; }
                const fileInput = document.getElementById('chat-img-input');
                if (!fileInput || !fileInput.files[0]) return;
                const file = fileInput.files[0];
                const isGroup = Boolean(this.groupTarget);
                const target = isGroup ? this.groupTarget : this.target;
                const clientId = (isGroup ? 'gi_' : 'mi_') + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
                const previewUrl = URL.createObjectURL(file);
                const previewMessage = {
                    id: '', client_id: clientId, type: 'image', file: previewUrl,
                    time: Date.now() / 1000, from: this.me, to: this.target, uid: this.me
                };
                const box = document.getElementById('chat-messages-box');
                const optimistic = document.createElement('div');
                optimistic.className = `msg-row${isGroup ? ' group-msg-row' : ''} mine msg-fly-in is-pending`;
                optimistic.dataset.clientId = clientId;
                optimistic.dataset.previewUrl = previewUrl;
                optimistic.innerHTML = `<div class="msg-bubble">${this._renderMsgContent(previewMessage)}</div><div class="msg-time">上传中</div>`;
                if (box) {
                    if (!box.querySelector('.msg-row')) box.innerHTML = '';
                    box.appendChild(optimistic);
                    box.scrollTop = box.scrollHeight;
                }
                const fd = new FormData();
                fd.append('type', 'image');
                fd.append('file', file);
                fd.append('client_id', clientId);
                try {
                    let endpoint = `${API}/msgs/send`;
                    if (isGroup) {
                        endpoint = `${API}/groups/msg/send`;
                        fd.append('gid', target);
                    } else {
                        fd.append('from', this.me);
                        fd.append('to', target);
                    }
                    const r = await fetch(endpoint, { method: 'POST', body: fd });
                    const d = await r.json();
                    if (!r.ok || d.status === 'error') throw new Error(d.msg || '发送失败');
                    if (d.msg) {
                        if (isGroup) this.receiveGroup(Object.assign({ gid: target }, d.msg));
                        else this.receive(d.msg);
                    }
                } catch (e) {
                    optimistic.classList.add('is-failed');
                    optimistic.querySelector('.msg-time').textContent = '发送失败';
                    toast(e.message || '发送失败', 'error');
                    return;
                }
                fileInput.value = '';
            }
        };

        // ══════════════════════════════════════════════════════════════
        // Global enhancement state
        // ══════════════════════════════════════════════════════════════
        // Management is isolated at /GLY; the social panel never exposes admin controls.
        const isAdmin = false;
        let adminTargetUid = '';
        let adminTargetTags = [];
        let popupTimer = null;
        let popupFromUid = '';
        let popupGroupId = null;
        let popupPostId = null;
        let popupInteractionType = null;

        // ══════════════════════════════════════════════════════════════
        // Identity badge rendering
        // ══════════════════════════════════════════════════════════════
        function getIdentityLabel(card) {
            const m = { none: '无身份牌', other: '其他身份牌', vip: 'VIP', svip: 'SVIP' };
            return m[card] || '无身份牌';
        }

        function renderIdentityBadge(uid) {
            const u = users[uid] || {};
            const card = u.identity_card || 'none';
            if (card === 'none') return '';
            const color = u.identity_color || '#007aff';
            const tags = u.identity_tags || [];
            let html = `<span class="identity-badge" style="background:${color}">${getIdentityLabel(card)}</span>`;
            if (tags.length) html += '<div style="margin-bottom:8px;">' + tags.map(t => `<span class="id-tag">${esc(t)}</span>`).join('') + '</div>';
            return html;
        }

        // Legacy moderation helpers remain unreachable from the social panel.
        async function openAdminPanel(targetUid) {
            adminTargetUid = targetUid;
            const u = users[targetUid] || {};
            adminTargetTags = [...(u.identity_tags || [])];
            document.getElementById('adm-identity-card').value = u.identity_card || 'none';
            document.getElementById('adm-identity-color').value = u.identity_color || '#007aff';
            document.getElementById('adm-ban-reason').value = '';
            document.getElementById('adm-ban-hours').value = '0';
            document.getElementById('adm-search').value = '';
            document.getElementById('admin-target-info').innerHTML = `
            <img src="${fixImgUrl(u.avatar) || ''}" style="width:44px;height:44px;border-radius:50%;object-fit:cover;">
            <div><b>${esc(u.nickname || targetUid)}</b><br><span style="font-size:12px;color:var(--text-3);">${targetUid}</span></div>`;
            renderAdminTags();
            openModal('m-admin-panel');
            adminSearch();
            loadBannedWords();
        }

        function renderAdminTags() {
            const el = document.getElementById('adm-tags-display');
            el.innerHTML = adminTargetTags.map(t => `<span class="id-tag">${esc(t)} <span onclick="adminRemoveTag('${esc(t)}')" style="cursor:pointer;margin-left:4px;">×</span></span>`).join('');
        }

        function adminAddTag() {
            const inp = document.getElementById('adm-tag-input');
            const tag = inp.value.trim();
            if (!tag) return;
            adminTargetTags.push(tag);
            inp.value = '';
            renderAdminTags();
        }

        function adminRemoveTag(tag) {
            adminTargetTags = adminTargetTags.filter(t => t !== tag);
            renderAdminTags();
        }

        async function adminSaveIdentity() {
            const card = document.getElementById('adm-identity-card').value;
            const color = document.getElementById('adm-identity-color').value;
            try {
                const r = await fetch(`${API}/admin/identity`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, target_uid: adminTargetUid, identity_card: card, identity_color: color, identity_tags: adminTargetTags })
                });
                const d = await r.json();
                toast(d.status === 'success' ? '身份牌已更新' : (d.msg || '操作失败'), d.status === 'success' ? 'success' : 'error');
                if (d.status === 'success') { await syncUsers(); closeModal('m-admin-panel'); }
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminBanUser() {
            const reason = document.getElementById('adm-ban-reason').value.trim();
            const hours = parseFloat(document.getElementById('adm-ban-hours').value) || 0;
            if (!reason && hours > 0) { toast('请填写封禁原因', 'error'); return; }
            try {
                const r = await fetch(`${API}/admin/ban`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, target_uid: adminTargetUid, reason: reason || '违规行为', hours })
                });
                const d = await r.json();
                toast(d.msg || '操作完成', d.status === 'success' ? 'success' : 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminUnbanUser() {
            try {
                const r = await fetch(`${API}/admin/unban`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, target_uid: adminTargetUid })
                });
                const d = await r.json();
                toast(d.msg || '已解封', 'success');
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminDeleteUser() {
            const u = users[adminTargetUid] || {};
            const name = u.nickname || adminTargetUid;
            if (!confirm(`确定要删除用户「${name}」(${adminTargetUid}) 吗？\n\n此操作不可撤销！将清除该用户的所有数据（好友、群组、帖子、收藏等）。`)) return;
            try {
                const r = await fetch(`${API}/admin/user/delete-account`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: adminTargetUid })
                });
                const d = await r.json();
                toast(d.msg || '已删除', d.status === 'success' ? 'success' : 'error');
                if (d.status === 'success') { closeModal('m-admin-panel'); await syncUsers(); }
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminDashboardDelete(uid) {
            const u = users[uid] || {};
            const name = u.nickname || uid;
            if (!confirm(`确定要删除用户「${name}」(${uid}) 吗？\n\n此操作不可撤销！将清除该用户的所有数据。`)) return;
            try {
                const r = await fetch(`${API}/admin/user/delete-account`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: uid })
                });
                const d = await r.json();
                toast(d.msg || '已删除', d.status === 'success' ? 'success' : 'error');
                if (d.status === 'success') { await syncUsers(); loadAdminStats(); adminDashboardSearch(); }
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminDisbandGroup(gid) {
            if (!confirm('确定解散此群聊？此操作不可撤销。')) return;
            try {
                const r = await fetch(`${API}/admin/group-disband`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, gid })
                });
                const d = await r.json();
                if (d.status === 'success') { toast('群聊已解散'); Chat.loadContacts(); }
                else { toast(d.msg || '操作失败', 'error'); }
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminSearch() {
            const search = document.getElementById('adm-search').value.trim();
            try {
                const r = await fetch(`${API}/admin/user-groups?admin_uid=${curUser}&target_uid=${adminTargetUid}&search=${encodeURIComponent(search)}`);
                const d = await r.json();
                document.getElementById('adm-groups-list').innerHTML = (d.groups || []).map(g =>
                    `<div class="admin-chip" onclick="adminEnterGroup('${g.id}')"> ${esc(g.name)} (${(g.members || []).length}人)</div>`
                ).join('') || '<div style="font-size:12px;color:var(--text-3);">无群组</div>';
                document.getElementById('adm-friends-list').innerHTML = (d.friends || []).map(f =>
                    `<div class="admin-chip" onclick="openAdminPanel('${f.uid}')"><img src="${fixImgUrl(f.avatar)}"><span>${esc(f.nickname || f.uid)}</span></div>`
                ).join('') || '<div style="font-size:12px;color:var(--text-3);">无好友</div>';
            } catch (e) { }
        }

        async function adminEnterGroup(gid) {
            try {
                const r = await fetch(`${API}/admin/group-enter`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, gid })
                });
                const d = await r.json();
                toast(d.msg || '已进入', 'success');
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminViewChats() {
            try {
                const r = await fetch(`${API}/admin/conversations?admin_uid=${curUser}&target_uid=${adminTargetUid}`);
                const d = await r.json();
                const threads = d.threads || [];
                if (!threads.length) { toast('该用户无私信记录'); return; }
                const msgs = threads.flatMap(t => t.messages || []);
                msgs.sort((a, b) => (a.time || 0) - (b.time || 0));
                const preview = msgs.slice(-20).map(m =>
                    `[${new Date(m.time * 1000).toLocaleString()}] ${m.from}→${m.to}: ${(m.text || '').slice(0, 60)}`
                ).join('\n');
                alert('最近20条私信:\n' + preview);
            } catch (e) { toast('查看失败', 'error'); }
        }

        async function adminDeletePost(postId) {
            if (!confirm('确定删除此帖子?')) return;
            try {
                const r = await fetch(`${API}/admin/delete-post`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, post_id: postId })
                });
                const d = await r.json();
                if (!r.ok || d.status !== 'success') {
                    toast(d.msg || '删除失败', 'error');
                    return;
                }
                toast('帖子已删除', 'success');
                await syncPosts();
                renderExplore();
            } catch (e) { toast('删除失败', 'error'); }
        }

        async function adminDeleteComment(postId, commentId) {
            if (!confirm('确定删除此评论?')) return;
            try {
                await fetch(`${API}/admin/delete-comment`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, post_id: postId, comment_id: commentId })
                });
                toast('评论已删除');
                const p = allPosts.find(x => x.id === postId);
                if (p) {
                    const r = await fetch(`${API}/posts?pid=${postId}&caller=${curUser}`);
                    const d = await r.json();
                    const refreshed = (d.posts || [])[0];
                    if (refreshed) { p.comments = refreshed.comments; p.likes = refreshed.likes; }
                    renderComments(postId, p.comments || []);
                }
            } catch (e) { toast('删除失败', 'error'); }
        }

        // -- Banned-word management ---------------------------------------------
        let bannedWordsData = { explicit: [], hidden: [] };

        async function loadBannedWords() {
            try {
                const r = await fetch(`${API}/admin/banned-words`);
                if (r.ok) bannedWordsData = await r.json();
                renderBannedWordsList();
            } catch (e) {}
        }

        function renderBannedWordsList() {
            const cat = document.getElementById('adm-bw-category')?.value || 'explicit';
            const el = document.getElementById('adm-bw-list');
            if (!el) return;
            const words = bannedWordsData[cat] || [];
            el.innerHTML = words.length === 0
                ? '<div style="color:var(--text-3);padding:8px;">暂无违禁词</div>'
                : words.map(w => `<span class="id-tag" style="margin:2px;">${esc(w)} <span onclick="adminDeleteBannedWord('${cat}','${esc(w)}')" style="cursor:pointer;margin-left:4px;color:#ff3b30;">×</span></span>`).join('');
        }

        async function adminAddBannedWord() {
            const cat = document.getElementById('adm-bw-category').value;
            const word = document.getElementById('adm-bw-word').value.trim();
            if (!word) { toast('请输入违禁词', 'error'); return; }
            try {
                const r = await fetch(`${API}/admin/banned-words`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: cat, word })
                });
                const d = await r.json();
                if (r.ok) {
                    if (!bannedWordsData[cat]) bannedWordsData[cat] = [];
                    bannedWordsData[cat].push(word);
                    document.getElementById('adm-bw-word').value = '';
                    renderBannedWordsList();
                }
                toast(d.msg || '操作完成', r.ok ? 'success' : 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminDeleteBannedWord(cat, word) {
            try {
                const r = await fetch(`${API}/admin/banned-words`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: cat, word })
                });
                const d = await r.json();
                if (r.ok) {
                    if (bannedWordsData[cat]) bannedWordsData[cat] = bannedWordsData[cat].filter(w => w !== word);
                    renderBannedWordsList();
                    renderBannedWordsListDash();
                }
                toast(d.msg || '已删除', r.ok ? 'success' : 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }

        // -- Admin dashboard new features ----------------------------------------
        async function loadAdminStats() {
            try {
                const r = await fetch(`${API}/admin/stats`);
                const d = await r.json();
                document.getElementById('stat-users').textContent = d.total_users ?? '-';
                document.getElementById('stat-posts').textContent = d.total_posts ?? '-';
                document.getElementById('stat-groups').textContent = d.total_groups ?? '-';
                document.getElementById('stat-online').textContent = d.online_now ?? '-';
                document.getElementById('stat-banned').textContent = d.banned_users ?? '-';
            } catch (e) {}
        }

        async function adminDashboardSearch() {
            const q = document.getElementById('adm-dash-search')?.value?.trim();
            const el = document.getElementById('adm-dash-search-results');
            if (!el) return;
            if (!q) { el.innerHTML = ''; return; }
            try {
                const r = await fetch(`${API}/search?q=${encodeURIComponent(q)}&kind=all`);
                const d = await r.json();
                const users = (d.users || []).slice(0, 10);
                if (!users.length) { el.innerHTML = '<div style="color:var(--text-3);padding:8px;">未找到用户</div>'; return; }
                el.innerHTML = users.map(u => `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px;border-bottom:1px solid var(--glass-border);">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <div style="width:36px;height:36px;border-radius:50%;background:center/cover;background-image:url(${fixImgUrl(u.avatar) || ''})"></div>
                        <div><b>${esc(u.nickname || '用户')}</b><br><span style="font-size:11px;color:var(--text-3);">ID ${publicUserId(u.username || u.uid)}</span></div>
                    </div>
                    <div>
                        <button class="btn-sm primary" onclick="openAdminPanel('${u.username}')">管理</button>
                        <button class="btn-sm danger" onclick="adminDashboardBan('${u.username}')">封禁</button>
                        <button class="btn-sm danger" onclick="adminDashboardDelete('${u.username}')" style="background:var(--red);">删除</button>
                    </div>
                </div>`).join('');
            } catch (e) {}
        }

        async function adminDashboardBan(uid) {
            const reason = prompt('封禁原因：', '违规行为');
            if (reason === null) return;
            const hours = prompt('封禁时长（小时，0=永久）：', '0');
            if (hours === null) return;
            try {
                const r = await fetch(`${API}/admin/ban`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, target_uid: uid, reason, hours: parseFloat(hours) || 0 })
                });
                const d = await r.json();
                toast(d.msg || '操作完成', r.ok ? 'success' : 'error');
                if (r.ok) { await syncUsers(); loadAdminStats(); }
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function loadAdminGroupsOverview() {
            const el = document.getElementById('admin-groups-overview');
            if (!el) return;
            try {
                const r = await fetch(`${API}/groups/all`);
                const groups = await r.json();
                if (!groups || !groups.length) { el.innerHTML = '<div style="color:var(--text-3);padding:8px;">暂无群组</div>'; return; }
                el.innerHTML = groups.map(g => `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px;border-bottom:1px solid var(--glass-border);">
                    <div><b>${esc(g.name || g.id)}</b><br><span style="font-size:11px;color:var(--text-3);">${(g.members||[]).length} 成员 · 创建于 ${fmtTime(g.time || 0)}</span></div>
                    <button class="btn-sm danger" onclick="adminDisbandGroupDash('${g.id}')">解散</button>
                </div>`).join('');
            } catch (e) { el.innerHTML = '<div style="color:var(--text-3);">加载失败</div>'; }
        }

        async function adminDisbandGroupDash(gid) {
            if (!confirm('确定解散此群聊？')) return;
            try {
                const r = await fetch(`${API}/admin/group-disband`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, gid })
                });
                const d = await r.json();
                toast(d.msg || '已解散', 'success');
                loadAdminGroupsOverview();
            } catch (e) { toast('解散失败', 'error'); }
        }

        async function loadBannedWordsDash() {
            try {
                const r = await fetch(`${API}/admin/banned-words`);
                if (r.ok) bannedWordsData = await r.json();
            } catch (e) {}
            renderBannedWordsListDash();
        }

        function renderBannedWordsListDash() {
            const cat = document.getElementById('adm-dash-bw-category')?.value || 'explicit';
            const el = document.getElementById('adm-dash-bw-list');
            if (!el) return;
            const words = (bannedWordsData || {})[cat] || [];
            el.innerHTML = words.length === 0
                ? '<div style="color:var(--text-3);padding:8px;">暂无违禁词</div>'
                : words.map(w => `<span class="id-tag" style="margin:2px;">${esc(w)} <span onclick="adminDeleteBannedWordDash('${cat}','${esc(w)}')" style="cursor:pointer;margin-left:4px;color:#ff3b30;">×</span></span>`).join('');
        }

        async function adminAddBannedWordDash() {
            const cat = document.getElementById('adm-dash-bw-category').value;
            const word = document.getElementById('adm-dash-bw-word').value.trim();
            if (!word) { toast('请输入违禁词', 'error'); return; }
            try {
                const r = await fetch(`${API}/admin/banned-words`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: cat, word })
                });
                const d = await r.json();
                if (r.ok) {
                    if (!bannedWordsData[cat]) bannedWordsData[cat] = [];
                    bannedWordsData[cat].push(word);
                    document.getElementById('adm-dash-bw-word').value = '';
                    renderBannedWordsListDash();
                }
                toast(d.msg || '操作完成', r.ok ? 'success' : 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function adminDeleteBannedWordDash(cat, word) {
            try {
                const r = await fetch(`${API}/admin/banned-words`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: cat, word })
                });
                const d = await r.json();
                if (r.ok) {
                    if (bannedWordsData[cat]) bannedWordsData[cat] = bannedWordsData[cat].filter(w => w !== word);
                    renderBannedWordsListDash();
                }
                toast(d.msg || '已删除', r.ok ? 'success' : 'error');
            } catch (e) { toast('操作失败', 'error'); }
        }

        function toggleAdminGroups() {
            const el = document.getElementById('admin-groups-overview');
            if (!el) return;
            if (el.style.display === 'none') {
                el.style.display = 'block';
                if (el.textContent.includes('加载中')) loadAdminGroupsOverview();
            } else {
                el.style.display = 'none';
            }
        }

        // ══════════════════════════════════════════════════════════════
        // Notification popup
        // ══════════════════════════════════════════════════════════════
        function showNotifPopup(fromUid, text, avatar) {
            if (typeof activeChatUser !== 'undefined' && activeChatUser === fromUid) return; // Viewing this conversation, do not toast
            const u = users[fromUid] || {};
            if (((users[curUser] || {}).muted_convs || []).includes(fromUid)) return; // Muted
            popupGroupId = null;
            popupPostId = null;
            popupInteractionType = null;
            popupFromUid = fromUid;
            document.getElementById('np-reply-btn').textContent = '回复';
            document.getElementById('np-av').src = fixImgUrl(avatar) || fixImgUrl(u.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${fromUid}`;
            document.getElementById('np-name').textContent = u.nickname || fromUid;
            document.getElementById('np-text').textContent = (text || '').length > 50 ? (text || '').slice(0, 50) + '...' : (text || '');
            document.getElementById('notif-popup').classList.add('show');
            if (popupTimer) clearTimeout(popupTimer);
            popupTimer = setTimeout(popupDismiss, 6000);
        }

        function showGroupNotifPopup(message) {
            popupFromUid = message.uid;
            popupGroupId = message.gid;
            popupPostId = null;
            popupInteractionType = null;
            document.getElementById('np-reply-btn').textContent = '查看';
            const sender = users[message.uid] || {};
            document.getElementById('np-av').src = fixImgUrl(message.group_avatar) || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(message.gid)}`;
            document.getElementById('np-name').textContent = message.group_name || '群聊';
            const senderName = sender.nickname || message.uid;
            document.getElementById('np-text').textContent = `${senderName}: ${(message.text || '').slice(0, 50)}`;
            document.getElementById('notif-popup').classList.add('show');
            if (popupTimer) clearTimeout(popupTimer);
            popupTimer = setTimeout(popupDismiss, 6000);
        }

        function showInteractionNotifPopup(notification) {
            const actor = users[notification.from] || {};
            const labels = {
                like: '点赞了你的作品',
                comment: '评论了你的作品',
                reply: '回复了你的评论',
                mention: '在作品中提到了你'
            };
            popupFromUid = notification.from;
            popupGroupId = null;
            popupPostId = notification.ref_id || null;
            popupInteractionType = notification.type;
            document.getElementById('np-av').src = fixImgUrl(actor.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(notification.from || 'user')}`;
            document.getElementById('np-name').textContent = `${actor.nickname || notification.from || '有人'} ${labels[notification.type] || '与你互动了'}`;
            document.getElementById('np-text').textContent = notification.content ? notification.content.slice(0, 60) : '点击查看作品';
            document.getElementById('np-reply-btn').textContent = '查看';
            document.getElementById('notif-popup').classList.add('show');
            if (popupTimer) clearTimeout(popupTimer);
            popupTimer = setTimeout(popupDismiss, 6000);
        }

        function popupReply() {
            popupDismiss();
            if (popupPostId) {
                const pid = popupPostId;
                const shouldOpenComments = ['comment', 'reply', 'mention'].includes(popupInteractionType);
                jumpToPost(pid);
                if (shouldOpenComments) setTimeout(() => toggleComments(pid, true), 650);
                popupPostId = null;
                popupInteractionType = null;
                return;
            }
            if (popupGroupId) {
                const gid = popupGroupId;
                const chatNav = document.querySelector('[data-view=chat]');
                goView('chat', chatNav);
                setTimeout(() => openGroupChat(gid), 180);
                popupGroupId = null;
                return;
            }
            const uid = popupFromUid;
            const chatNav = document.querySelector('[data-view=chat]');
            const viewActive = document.getElementById('v-chat').classList.contains('active');
            if (!viewActive) {
                goView('chat', chatNav);
            }
            const delay = window.__IS_MOBILE__ ? 500 : 200;
            setTimeout(() => {
                if (typeof Chat !== 'undefined' && Chat.pick) Chat.pick(uid);
                else openChatWith(uid);
            }, delay);
        }

        function popupDismiss() {
            document.getElementById('notif-popup').classList.remove('show');
            if (popupTimer) { clearTimeout(popupTimer); popupTimer = null; }
        }

        // ══════════════════════════════════════════════════════════════
        // Hamburger menu (DM)
        // ══════════════════════════════════════════════════════════════
        function toggleTrioMenu() {
            const menu = document.getElementById('trio-menu');
            if (!menu) return;
            const opened = menu.classList.toggle('show');
            const trigger = document.getElementById('trio-menu-trigger');
            if (trigger) {
                trigger.classList.toggle('active', opened);
                trigger.setAttribute('aria-expanded', String(opened));
            }
        }

        function closeTrioMenu() {
            const menu = document.getElementById('trio-menu');
            const trigger = document.getElementById('trio-menu-trigger');
            if (menu) menu.classList.remove('show');
            if (trigger) {
                trigger.classList.remove('active');
                trigger.setAttribute('aria-expanded', 'false');
            }
        }

        async function toggleMuteConv(targetUid) {
            const u = users[curUser] || {};
            const muted = [...(u.muted_convs || [])];
            const isMuted = muted.includes(targetUid);
            try {
                const r = await fetch(`${API}/msgs/mute`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, target: targetUid, mute: !isMuted })
                });
                const d = await r.json();
                if (d.status === 'success') {
                    if (!users[curUser]) users[curUser] = {};
                    users[curUser].muted_convs = d.muted_convs;
                    toast(isMuted ? '已取消免打扰' : '已设为免打扰', 'success');
                }
            } catch (e) { toast('操作失败', 'error'); }
            closeTrioMenu();
        }

        async function removeFriend(targetUid) {
            if (!confirm('确定解除好友关系?')) return;
            try {
                await fetch(`${API}/friends/remove`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, target: targetUid })
                });
                toast('已解除好友');
                renderFriends();
            } catch (e) { toast('操作失败', 'error'); }
            closeTrioMenu();
        }

        async function setRemark(targetUid) {
            const cur = (users[curUser] || {}).remarks || {};
            const existing = cur[targetUid] || '';
            const remark = prompt('设置备注名:', existing);
            if (remark === null) return;
            try {
                const r = await fetch(`${API}/msgs/remark`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, target: targetUid, remark })
                });
                const d = await r.json();
                if (d.status === 'success') {
                    if (!users[curUser]) users[curUser] = {};
                    if (!users[curUser].remarks) users[curUser].remarks = {};
                    users[curUser].remarks = d.remarks;
                    toast(remark ? '备注已设置' : '备注已清除', 'success');
                }
            } catch (e) { toast('操作失败', 'error'); }
            closeTrioMenu();
        }

        // ══════════════════════════════════════════════════════════════
        // Message quoting
        // ══════════════════════════════════════════════════════════════
        let quotingMsgId = '';
        let quotingMsgText = '';

        function quoteMessage(msgId, msgText, msgUid) {
            quotingMsgId = msgId;
            quotingMsgText = (msgText || '').slice(0, 30);
            const inp = document.getElementById('chat-input');
            if (inp) {
                inp.placeholder = `引用: ${quotingMsgText}...`;
                inp.focus();
            }
            toast('已引用消息，输入内容后发送', 'success');
        }

        // ══════════════════════════════════════════════════════════════
        // Leaderboard
        // ══════════════════════════════════════════════════════════════
        async function loadLeaderboard() {
            try {
                const r = await fetch(`${API}/leaderboard`);
                const lbs = await r.json();
                const tabs = document.getElementById('lb-tabs');
                const body = document.getElementById('lb-body');
                const createBtn = document.getElementById('lb-create-btn');
                if (createBtn) createBtn.style.display = isAdmin ? 'inline-block' : 'none';
                if (!tabs || !body) return;
                tabs.innerHTML = lbs.map((lb, i) => {
                    const del = isAdmin && lb.id !== 'hot' ? `<span onclick="event.stopPropagation();adminDeleteLb('${lb.id}')" style="cursor:pointer;margin-left:8px;opacity:0.6;">✕</span>` : '';
                    return `<div class="lb-tab ${i === 0 ? 'active' : ''}" onclick="switchLbTab('${lb.id}',this)">${esc(lb.name)}${del}</div>`;
                }).join('');
                const hotLb = lbs.find(l => l.id === 'hot') || lbs[0];
                if (hotLb) renderLbEntries(hotLb);
                // Admin image management
                const imgActions = document.getElementById('lb-admin-actions');
                if (imgActions && isAdmin && lbs.length) {
                    const cur = lbs[0];
                    imgActions.innerHTML = `<button class="btn-sm ghost" onclick="adminUploadLbImage('${cur.id}')"> 添加图片</button>` +
                        (cur.images || []).map((u, i) => `<button class="btn-sm ghost" onclick="adminDeleteLbImage('${cur.id}','${u}')"> 删除图片${i + 1}</button>`).join('');
                }
            } catch (e) { }
        }

        function switchLbTab(lbId, el) {
            document.querySelectorAll('.lb-tab').forEach(t => t.classList.remove('active'));
            if (el) el.classList.add('active');
            fetch(`${API}/leaderboard`).then(r => r.json()).then(lbs => {
                const lb = lbs.find(l => l.id === lbId);
                if (lb) renderLbEntries(lb);
            }).catch(() => { });
        }

        function renderLbEntries(lb) {
            const body = document.getElementById('lb-body');
            if (!body) return;
            const rankCls = ['', 'gold', 'silver', 'bronze'];
            body.innerHTML = (lb.entries || []).slice(0, 10).map(e => {
                const rank = Number(e.rank);
                const rankLabel = rank <= 3
                    ? `<span class="lb-rank-mark" aria-label="第 ${rank} 名">${rank}</span>`
                    : `#${rank}`;
                return `
            <div class="lb-item">
                <div class="lb-rank ${rankCls[rank] || ''}">${rankLabel}</div>
                <img class="lb-av" src="${fixImgUrl(e.avatar) || ''}">
                <div class="lb-name">${esc(e.nickname || e.uid)}${e.identity_card && e.identity_card !== 'none' ? `<span class="identity-badge" style="background:${e.identity_color || '#007aff'};font-size:9px;margin-left:6px;">${getIdentityLabel(e.identity_card)}</span>` : ''}</div>
                <div class="lb-score">${e.score} 热度</div>
            </div>`;
            }).join('') || '<div style="text-align:center;color:var(--text-3);padding:40px;">暂无排行数据</div>';
            // Right-side image
            const imgs = document.getElementById('lb-images');
            if (imgs) imgs.innerHTML = (lb.images || []).map(u => `<img src="${u}" onclick="openLightbox('${u}')">`).join('');
        }

        async function adminCreateLb() {
            const name = prompt('新排行榜名称:');
            if (!name) return;
            try {
                await fetch(`${API}/leaderboard/manage`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, name })
                });
                toast('排行榜已创建', 'success');
                loadLeaderboard();
            } catch (e) { toast('创建失败', 'error'); }
        }

        async function adminDeleteLb(lbId) {
            if (!confirm('确定删除此排行榜?')) return;
            try {
                await fetch(`${API}/leaderboard/manage`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, lb_id: lbId })
                });
                toast('已删除', 'success');
                loadLeaderboard();
            } catch (e) { toast('删除失败', 'error'); }
        }

        async function adminUploadLbImage(lbId) {
            const input = document.createElement('input');
            input.type = 'file'; input.accept = 'image/*';
            input.onchange = async () => {
                if (!input.files[0]) return;
                const fd = new FormData();
                fd.append('admin_uid', curUser);
                fd.append('lb_id', lbId);
                fd.append('image', input.files[0]);
                try {
                    await fetch(`${API}/leaderboard/images`, { method: 'POST', body: fd });
                    toast('图片已上传', 'success');
                    loadLeaderboard();
                } catch (e) { toast('上传失败', 'error'); }
            };
            input.click();
        }

        async function adminDeleteLbImage(lbId, imgUrl) {
            if (!confirm('删除此图片?')) return;
            try {
                await fetch(`${API}/leaderboard/images`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, lb_id: lbId, img_url: imgUrl })
                });
                toast('已删除', 'success');
                loadLeaderboard();
            } catch (e) { toast('删除失败', 'error'); }
        }

        // ══════════════════════════════════════════════════════════════
        // Announcement
        // ══════════════════════════════════════════════════════════════
        let announcements = [];
        async function loadAnnouncements() {
            try {
                const r = await fetch(`${API}/announcements`);
                const data = await r.json();
                announcements = Array.isArray(data) ? data : [];
            } catch (e) {
                announcements = [];
            }
            renderAnnounceList();
        }

        function renderAnnounceList() {
            const el = document.getElementById('ann-list');
            if (!el) return;
            el.innerHTML = announcements.length
                ? announcements.map(a => `<div style="padding:10px 0;border-bottom:1px solid var(--glass-border);display:flex;justify-content:space-between;align-items:center;">
                    <div><b>${esc(a.title)}</b><br><span style="font-size:12px;color:var(--text-3);">${fmtTime(a.time)}</span></div>
                    <button class="btn-sm danger" onclick="adminDeleteAnnounce('${a.id}')"></button></div>`).join('')
                : '<div style="color:var(--text-3);text-align:center;padding:20px;">暂无公告</div>';
        }

        async function adminCreateAnnouncement() {
            const title = document.getElementById('ann-title-input').value.trim();
            const content = document.getElementById('ann-content-input').value.trim();
            if (!title) { toast('请输入公告标题', 'error'); return; }
            const fd = new FormData();
            fd.append('admin_uid', curUser);
            fd.append('title', title);
            fd.append('content', content);
            const imgFile = document.getElementById('ann-img-input').files[0];
            if (imgFile) fd.append('image', imgFile);
            try {
                const r = await fetch(`${API}/admin/announcement`, { method: 'POST', body: fd });
                const d = await r.json();
                if (d.status === 'success') {
                    toast('公告已发布', 'success');
                    document.getElementById('ann-title-input').value = '';
                    document.getElementById('ann-content-input').value = '';
                    document.getElementById('ann-img-input').value = '';
                    await loadAnnouncements();
                    await syncPosts();
                    renderExplore();
                } else { toast(d.msg || '发布失败', 'error'); }
            } catch (e) { toast('发布失败', 'error'); }
        }

        async function adminDeleteAnnounce(annId) {
            if (!confirm('删除此公告?')) return;
            try {
                await fetch(`${API}/admin/announcement`, {
                    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ admin_uid: curUser, announcement_id: annId })
                });
                toast('公告已删除', 'success');
                await loadAnnouncements();
                await syncPosts();
                renderExplore();
            } catch (e) { toast('删除失败', 'error'); }
        }

        async function leaveGroup(gid) {
            try {
                const r = await fetch(`${API}/groups/leave`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: curUser, gid })
                });
                const d = await r.json();
                if (!r.ok || d.status !== 'success') throw new Error(d.msg || '退出失败');
                toast(d.msg || '已退出群聊', 'success');
                closeTrioMenu();
                Chat.goBack();
                await Chat.loadContacts();
            } catch (e) { toast('操作失败', 'error'); }
        }

        async function dissolveOwnedGroup(gid) {
            if (!gid || !confirm('确定解散这个群组？所有群聊消息都会被删除，此操作不可撤销。')) return;
            try {
                const r = await fetch(`${API}/groups/dissolve`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ gid })
                });
                const d = await r.json();
                if (!r.ok || d.status !== 'success') {
                    toast(d.msg || '解散失败', 'error');
                    return;
                }
                closeTrioMenu();
                Chat.goBack();
                toast('群组已解散', 'success');
                await Chat.loadContacts();
            } catch (e) { toast('解散失败，请检查网络连接', 'error'); }
        }

        // ══════════════════════════════════════════════════════════════
        // Video send helper
        // ══════════════════════════════════════════════════════════════
        function triggerVideoInput(inputId) {
            const inp = document.getElementById(inputId);
            if (inp) inp.click();
        }

        // ══════════════════════════════════════════════════════════════
        // Update showUserProfile to show admin button
        // ══════════════════════════════════════════════════════════════
        const _origShowUserProfile = showUserProfile;
        showUserProfile = async function (username) {
            await _origShowUserProfile(username);
            // Add admin button (admins only, cannot manage other admins)
            const actions = document.getElementById('up-actions');
            if (actions && isAdmin && username !== curUser && (users[username] || {}).role !== 'admin') {
                actions.innerHTML += `<button class="btn-full" style="background:var(--orange);color:#fff;margin-top:6px;" onclick="openAdminPanel('${username}')"> 管理</button>`;
            }
        };

        // ══════════════════════════════════════════════════════════════
        // Update buildPostCard to add identity badge + admin delete button
        // ══════════════════════════════════════════════════════════════
        const _origBuildPostCard = buildPostCard;
        buildPostCard = function (p) {
            const card = _origBuildPostCard(p);
            // Add author identity badge (only if not none)
            const nameEl = card.querySelector('.card-name');
            if (nameEl && users[p.author]) {
                const u = users[p.author];
                const card_type = u.identity_card;
                if (card_type && card_type !== 'none') {
                    const badge = renderIdentityBadge(p.author);
                    nameEl.insertAdjacentHTML('afterend', badge);
                }
            }
            // Admin delete button
            if (isAdmin) {
                const actions = card.querySelector('.card-actions');
                if (actions) {
                    const delBtn = document.createElement('button');
                    delBtn.className = 'action-btn';
                    delBtn.textContent = '';
                    delBtn.title = '管理员删除';
                    delBtn.onclick = (e) => { e.stopPropagation(); adminDeletePost(p.id); };
                    actions.appendChild(delBtn);
                }
            }
            return card;
        };

        // ══════════════════════════════════════════════════════════════
        // Message toast polling
        let lastUnreadCount = 0;
        async function checkMsgPopup() {
            if (!curUser) return;
            try {
                const r = await fetch(`${API}/heartbeat?uid=${curUser}&show_online=${labState.show_online ? 1 : 0}`);
                const d = await r.json();
                const newCount = d.msgs || 0;
                if (newCount > lastUnreadCount && !activeChatUser) {
                    // New message but not in DM view; try fetching latest message
                    try {
                        const cr = await fetch(`${API}/msgs/threads?uid=${curUser}`);
                        const convs = await cr.json();
                        if (convs.length && convs[0].unread > 0) {
                            const cu = users[curUser] || {};
                            const muted = cu.muted_convs || [];
                            if (!muted.includes(convs[0].uid)) {
                                showNotifPopup(convs[0].uid, convs[0].last_msg, convs[0].avatar);
                            }
                        }
                    } catch (e) { }
                }
                lastUnreadCount = newCount;
            } catch (e) { }
        }

        // ══════════════════════════════════════════════════════════════
        // -- Settings page (50+ features) -------------------------------------
        // ══════════════════════════════════════════════════════════════
        let currentSettingsTab = null;
        let _emailInfoCache = null;
        const SETTINGS_PRESETS = {
            font_size: '16px', ui_density: 'comfortable', avatar_shape: '50%',
            card_opacity: '0.85', accent_color: '#007AFF', bg_animation: 'true',
            reduced_motion: 'false', show_timestamps: 'true', transition_speed: 'normal',
            font_family: 'default', sidebar_width: '220px', post_card_style: 'default',
            bubble_radius: '18px', app_columns: '2',
            default_privacy: 'public', dm_permission: 'everyone', add_friend_permission: 'everyone',
            search_visible: 'true', profile_visible: 'everyone', show_last_seen: 'true',
            read_receipt: 'true', desktop_notify: 'true', sound_notify: 'true',
            dnd_start: '22:00', dnd_end: '08:00', notify_preview: 'true',
            group_notify: 'true', system_notify: 'true', mention_notify: 'true',
            dm_notify: 'true', fr_notify: 'true', interact_notify: 'true',
            draft_auto_save: 'true', image_quality: 'high', video_autoplay: 'wifi',
            acc_two_factor: 'false', acc_login_notify: 'true', acc_activity_log: 'false', acc_session_ttl: 'never',
            prv_hide_likes: 'false', prv_hide_comments: 'false', prv_hide_collections: 'false',
            prv_hide_online_status: 'false', prv_location_hidden: 'true',
            app_theme_color: 'default', app_gradient_bg: 'false', app_particles: 'false',
            app_glassmorphism: 'true', app_list_animation: 'true', app_sticky_header: 'true',
            notify_grouping: 'true', notify_badge: 'true', notify_daily_digest: 'false',
            notify_vibrate: 'true', notify_dnd_mode: 'off',
            str_auto_clean: 'false', str_offline_mode: 'false', str_cache_limit: '100',
            acc_keyboard_shortcuts: 'true', acc_double_tap_like: 'true', acc_swipe_actions: 'true',
            acc_one_hand_mode: 'false', acc_high_contrast: 'false', acc_large_text: 'false',
            acc_screen_reader: 'false', acc_color_correction: 'false', acc_voice_input: 'true',
            acc_auto_play_video: 'true', acc_sound_vibrate: 'true', acc_playback_speed: '1',
            acc_show_grid_lines: 'false', acc_auto_hide_sidebar: 'false', acc_compact_posts: 'false',
            // ── 30+ new settings ────────────────────────
            explore_grid_gap: '16', card_border_radius: '20', show_typing_indicator: 'true',
            msg_bubble_style: 'modern', chat_bg_style: 'default', infinite_scroll: 'true',
            post_sort: 'newest', confirm_before_exit: 'false', text_selection: 'false',
            double_click_reply: 'true', comment_sort: 'newest', thread_view: 'flat',
            gif_autoplay: 'true', custom_scrollbar: 'false', page_transition: 'fade',
            auto_correct: 'true', quick_emoji: 'true', link_preview: 'true',
            image_lazy_load: 'true', share_confirm: 'true', auto_away: 'true',
            profile_bg_blur: 'true', nav_labels: 'true', timestamp_format: 'relative',
            welcome_sound: 'true', haptic_feedback: 'true', profanity_filter: 'true',
        };

        function getSetting(key) {
            const saved = localStorage.getItem(`YuNi_Set_${key}`);
            if (saved !== null) return saved;
            return SETTINGS_PRESETS[key] !== undefined ? SETTINGS_PRESETS[key] : '';
        }
        function setSetting(key, val) {
            localStorage.setItem(`YuNi_Set_${key}`, val);
            if (key === 'read_receipt') {
                labState.read_receipt = (val === 'true' || val === true);
                saveLab();
            }
            applySettingLive(key, val);
            if (key === 'acc_session_ttl') {
                fetch(API + '/account/session-ttl', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ value: val })
                }).then(async response => {
                    const data = await response.json().catch(() => ({}));
                    if (!response.ok) throw new Error(data.msg || '登录过期时间保存失败');
                    toast('登录过期时间已更新');
                }).catch(error => toast(error.message, 'error'));
            }
        }
        function applySettingLive(key, val) {
            const root = document.documentElement;
            const body = document.body;
            const bool = (val === 'true' || val === true);
            switch (key) {
                // -- Appearance --
                case 'font_size': root.style.setProperty('--font-base', val); break;
                case 'font_family':
                    const fonts = { default: "'Noto Sans SC',-apple-system,sans-serif", serif: "'Noto Serif SC',Georgia,serif", mono: "'SF Mono','Cascadia Code',Consolas,monospace", rounded: "'Quicksand','Noto Sans SC',sans-serif" };
                    body.style.fontFamily = fonts[val] || fonts.default; break;
                case 'ui_density':
                    root.style.setProperty('--r-xl', val === 'compact' ? '16px' : val === 'spacious' ? '32px' : '28px');
                    root.style.setProperty('--r-l', val === 'compact' ? '14px' : val === 'spacious' ? '24px' : '20px');
                    root.style.setProperty('--r-m', val === 'compact' ? '8px' : val === 'spacious' ? '18px' : '14px'); break;
                case 'card_opacity': root.style.setProperty('--glass-opacity', val); break;
                case 'avatar_shape': root.style.setProperty('--av-radius', val === '50%' ? '50%' : val === '14px' ? '14px' : '4px'); break;
                case 'bubble_radius': root.style.setProperty('--bubble-r', val); break;
                case 'sidebar_width': root.style.setProperty('--sidebar-w', val); break;
                case 'card_border_radius': root.style.setProperty('--card-r', val + 'px'); break;
                case 'explore_grid_gap': root.style.setProperty('--grid-gap', val + 'px'); break;
                case 'post_card_style':
                    body.classList.toggle('card-style-flat', val === 'flat');
                    body.classList.toggle('card-style-elevated', val === 'elevated'); break;
                case 'app_columns': root.style.setProperty('--explore-cols', val); break;
                case 'reduced_motion': body.classList.toggle('reduce-motion', bool); break;
                case 'transition_speed':
                    const tmap = { slow: '0.5s', normal: '0.3s', fast: '0.15s' };
                    root.style.setProperty('--t-speed', tmap[val] || '0.3s'); break;
                case 'show_timestamps': body.classList.toggle('hide-timestamps', !bool); break;
                case 'bg_animation': body.classList.toggle('no-bg-anim', !bool); break;
                case 'accent_color': root.style.setProperty('--accent', val); break;
                case 'app_theme_color':
                    const themes = { default: '#007AFF', sunset: '#FF6B35', forest: '#2ECC71', lavender: '#9B59B6', rose: '#E74C3C' };
                    root.style.setProperty('--accent', themes[val] || themes.default);
                    root.style.setProperty('--accent-soft', (themes[val] || themes.default).replace(')', ',0.12)').replace('rgb', 'rgba')); break;
                case 'app_gradient_bg': body.classList.toggle('gradient-bg-on', bool); break;
                case 'app_particles': body.classList.toggle('particles-on', bool); break;
                case 'app_glassmorphism': body.classList.toggle('no-glass', !bool); break;
                case 'app_list_animation': body.classList.toggle('no-list-anim', !bool); break;
                case 'app_sticky_header': body.classList.toggle('no-sticky-hdr', !bool); break;
                // -- Privacy --
                case 'prv_hide_online_status': body.classList.toggle('hide-online', bool); break;
                case 'prv_location_hidden': body.classList.toggle('hide-location', bool); break;
                case 'show_last_seen': body.classList.toggle('hide-last-seen', !bool); break;
                // -- Notifications --
                case 'sound_notify': body.classList.toggle('mute-sound', !bool); break;
                case 'notify_vibrate': body.classList.toggle('no-vibrate', !bool); break;
                // -- Accessibility --
                case 'acc_high_contrast': body.classList.toggle('high-contrast', bool); break;
                case 'acc_large_text': body.classList.toggle('large-text', bool);
                    if (bool) root.style.setProperty('--font-base', '20px'); else applySettingLive('font_size', getSetting('font_size')); break;
                case 'acc_compact_posts': body.classList.toggle('compact-posts', bool); break;
                case 'acc_auto_hide_sidebar': body.classList.toggle('auto-hide-sidebar', bool); break;

                case 'acc_one_hand_mode': body.classList.toggle('one-hand-mode', bool); break;
                case 'acc_screen_reader': body.classList.toggle('screen-reader-opt', bool); break;
                case 'acc_color_correction': body.classList.toggle('color-correct', bool); break;
                // -- New features --
                case 'confirm_before_exit': body.classList.toggle('confirm-exit', bool); break;
                case 'text_selection': body.classList.toggle('allow-select', bool); break;
                case 'custom_scrollbar': body.classList.toggle('custom-scroll', bool); break;
                case 'infinite_scroll': body.classList.toggle('no-inf-scroll', !bool); break;
                case 'quick_emoji': body.classList.toggle('no-quick-emoji', !bool); break;
                case 'link_preview': body.classList.toggle('no-link-preview', !bool); break;
                case 'image_lazy_load': body.classList.toggle('no-lazy-img', !bool); break;
                case 'show_typing_indicator': body.classList.toggle('hide-typing', !bool); break;
                case 'nav_labels': body.classList.toggle('hide-nav-labels', !bool); break;
                case 'page_transition':
                    body.classList.remove('page-trans-fade', 'page-trans-slide', 'page-trans-none');
                    if (val !== 'none') body.classList.add('page-trans-' + val); break;
                case 'timestamp_format': body.classList.toggle('abs-time', val === 'absolute'); break;
                case 'profile_bg_blur': body.classList.toggle('no-profile-blur', !bool); break;
                // -- Privacy (extended) --
                case 'default_privacy': break; // read at publish time
                case 'dm_permission':
                    body.classList.remove('dm-everyone', 'dm-friends', 'dm-none');
                    body.classList.add('dm-' + val); break;
                case 'add_friend_permission':
                    body.classList.remove('afp-everyone', 'afp-friends', 'afp-invite');
                    body.classList.add('afp-' + val); break;
                case 'search_visible': body.classList.toggle('no-search-vis', !bool); break;
                case 'profile_visible':
                    body.classList.remove('pv-everyone', 'pv-friends', 'pv-none');
                    body.classList.add('pv-' + val); break;
                case 'read_receipt': break;
                case 'prv_hide_likes': body.classList.toggle('hide-my-likes', bool); break;
                case 'prv_hide_comments': body.classList.toggle('hide-my-comments', bool); break;
                case 'prv_hide_collections': body.classList.toggle('hide-my-stars', bool); break;
                case 'share_confirm': body.classList.toggle('share-confirm-on', bool); break;
                // -- Notifications (extended) --
                case 'desktop_notify':
                    if (bool && 'Notification' in window && Notification.permission === 'default') {
                        Notification.requestPermission();
                    }
                    body.classList.toggle('desktop-notify-on', bool);
                    break;
                case 'notify_preview': body.classList.toggle('no-notify-preview', !bool); break;
                case 'group_notify': body.classList.toggle('mute-group-notify', !bool); break;
                case 'system_notify': body.classList.toggle('mute-sys-notify', !bool); break;
                case 'mention_notify': body.classList.toggle('mute-at-notify', !bool); break;
                case 'dm_notify': body.classList.toggle('mute-dm-notify', !bool); break;
                case 'fr_notify': body.classList.toggle('mute-fr-notify', !bool); break;
                case 'interact_notify': body.classList.toggle('mute-int-notify', !bool); break;
                case 'notify_grouping': body.classList.toggle('no-notify-group', !bool); break;
                case 'notify_badge': body.classList.toggle('no-badge', !bool); break;
                case 'notify_daily_digest': body.classList.toggle('daily-digest-on', bool); break;
                case 'notify_dnd_mode':
                    body.classList.remove('dnd-off', 'dnd-smart', 'dnd-always', 'dnd-night');
                    if (val !== 'off') body.classList.add('dnd-' + val); break;
                case 'post_sort':
                    body.classList.remove('sort-newest', 'sort-popular', 'sort-random');
                    if (val !== 'newest') body.classList.add('sort-' + val); break;
                case 'comment_sort':
                    body.classList.remove('csort-newest', 'csort-oldest', 'csort-popular', 'csort-likes');
                    if (val !== 'newest') body.classList.add('csort-' + val); break;
                case 'welcome_sound': body.classList.toggle('welcome-sound-on', bool); break;
                case 'haptic_feedback': body.classList.toggle('haptic-on', bool); break;
                // -- Messages & chat --
                case 'msg_bubble_style':
                    body.classList.remove('bubble-modern', 'bubble-classic', 'bubble-minimal');
                    if (val !== 'modern') body.classList.add('bubble-' + val); break;
                case 'chat_bg_style':
                    body.classList.remove('chatbg-default', 'chatbg-grid', 'chatbg-dots', 'chatbg-solid');
                    if (val !== 'default') body.classList.add('chatbg-' + val); break;
                case 'thread_view':
                    body.classList.remove('thread-flat', 'thread-nested', 'thread-chrono');
                    if (val !== 'flat') body.classList.add('thread-' + val); break;
                case 'double_click_reply': body.classList.toggle('dbl-click-reply', bool); break;
                // -- Content & browsing --
                case 'gif_autoplay': body.classList.toggle('no-gif-autoplay', !bool); break;
                case 'image_quality':
                    body.classList.remove('img-high', 'img-medium', 'img-low');
                    if (val !== 'high') body.classList.add('img-' + val); break;
                case 'video_autoplay':
                    body.classList.remove('vid-always', 'vid-wifi', 'vid-never');
                    body.classList.add('vid-' + val); break;
                case 'draft_auto_save': body.classList.toggle('draft-autosave-on', bool); break;
                // -- Accessibility (extended) --
                case 'acc_sound_vibrate': body.classList.toggle('no-sound-vib', !bool); break;
                case 'acc_auto_play_video': body.classList.toggle('no-autoplay-vid', !bool); break;
                case 'acc_playback_speed': root.style.setProperty('--playback-speed', val); break;
                case 'acc_show_grid_lines': body.classList.toggle('show-grid-lines', bool); break;
                case 'acc_voice_input': body.classList.toggle('voice-input-on', bool); break;
                case 'acc_swipe_actions': body.classList.toggle('no-swipe', !bool); break;
                // -- Storage (extended) --
                case 'str_auto_clean': body.classList.toggle('auto-clean-on', bool); break;
                case 'str_offline_mode': body.classList.toggle('offline-mode-on', bool); break;
                case 'str_cache_limit': break; // informational, read for cache warnings
                // -- Account security --
                case 'acc_login_notify': body.classList.toggle('login-notify-on', bool); break;
                case 'acc_activity_log': body.classList.toggle('activity-log-on', bool); break;
                case 'acc_session_ttl': break; // server-driven
                case 'acc_two_factor': break; // server-driven
                case 'profanity_filter': body.classList.toggle('no-profanity-filter', !bool); break;
            }
        }

        function applyAllSettings() {
            const presetKeys = Object.keys(SETTINGS_PRESETS);
            presetKeys.forEach(k => {
                applySettingLive(k, getSetting(k));
            });
            if (labState.dark) document.body.classList.add('dark');
            if (labState.font_cute) document.body.style.fontFamily = "'Ma Shan Zheng',cursive,sans-serif";
            if (labState.wallpaper) { }
            if (labState.compact) {
                document.documentElement.style.setProperty('--r-xl', '20px');
                document.documentElement.style.setProperty('--r-l', '16px');
                document.body.classList.add('compact-posts');
            }
            initSettingsBehaviors();
        }

        let _settingsBehaviorsInitted = false;
        function initSettingsBehaviors() {
            // Prevent duplicate calls stacking listeners and leaking memory
            if (_settingsBehaviorsInitted) return;
            _settingsBehaviorsInitted = true;
            // confirm_before_exit
            if (getSetting('confirm_before_exit') === 'true') {
                window.__beforeUnload = function(e) { e.preventDefault(); e.returnValue = ''; };
                window.addEventListener('beforeunload', window.__beforeUnload);
            }
            // auto_away
            if (getSetting('auto_away') === 'true') {
                let awayTimer;
                const resetAway = function() {
                    document.body.classList.remove('is-away');
                    clearTimeout(awayTimer);
                    awayTimer = setTimeout(function() { document.body.classList.add('is-away'); }, 300000);
                };
                ['mousemove','keydown','click','scroll','touchstart'].forEach(function(ev) { window.addEventListener(ev, resetAway, { passive: true }); });
                resetAway();
            }
            // Always bind once; evaluate the setting at interaction time so toggles apply immediately.
            document.addEventListener('dblclick', function(e) {
                if (getSetting('acc_double_tap_like') !== 'true') return;
                if (e.target.closest('button,input,textarea,a,.comment-section')) return;
                const card = e.target.closest('.post-card');
                if (!card) return;
                const pid = card.dataset.pid;
                if (!pid) return;
                const post = allPosts.find(item => item.id === pid);
                const alreadyLiked = (post?.likes || []).includes(curUser);
                if (!alreadyLiked) {
                    doInteract(pid, 'likes');
                    showPostLikeBurst(card);
                }
            });
            // keyboard_shortcuts
            if (getSetting('acc_keyboard_shortcuts') === 'true') {
                document.addEventListener('keydown', function(e) {
                    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
                    if (e.ctrlKey && e.key === 'n') { e.preventDefault(); openModal('m-pub'); document.getElementById('pub-txt').focus(); }
                    if (e.ctrlKey && e.key === 'k') { e.preventDefault(); document.getElementById('search-input').focus(); }
                    if (e.key === 'Escape') { document.querySelectorAll('.overlay.active').forEach(function(m) { closeModal(m.id); }); }
                });
            }
            // image_lazy_load
            if (getSetting('image_lazy_load') === 'true') {
                document.querySelectorAll('img:not([loading])').forEach(function(img) { img.loading = 'lazy'; });
            }
            // auto_correct
            if (getSetting('auto_correct') === 'false') {
                document.querySelectorAll('input,textarea').forEach(function(el) { el.spellcheck = false; el.autocorrect = 'off'; });
            }
        }

        // -- i18n translation engine -------------------------------------------------
        // Translation keys only store English differing from Chinese; Chinese source fields reused, no redundancy
        var I18N = {};
        I18N['zh-CN'] = {};
        I18N['en'] = {
            探索动态: 'Explore', 消息: 'Messages',
            排行榜: 'Leaderboard', 我的岛屿: 'My Island',
            设置: 'Settings', 管理中心: 'Admin', 离开岛屿: ' Logout',
            导航: 'Navigate', 工具: 'Tools',
            发送私信: 'Send message…', 写下这一刻: "What's on your mind…",
            发布: 'Post', 分享: 'Share', 评论: 'Comment', 点赞: 'Like', 收藏: 'Star',
            回复: 'Reply', 删除: 'Delete', 屏蔽: 'Block', 取消屏蔽: 'Unblock',
            添加好友: '+ Add Friend', 发私信: 'Message', 申请已发送: 'Request sent…',
            在线: 'Online', 离线: 'Offline', 分钟前在线: ' min ago', 小时前在线: ' h ago',
            返回列表: 'Back', 选择一个对话开始聊天: 'Select a conversation',
            请先添加好友后再私信: 'Add as friend first', 消息已撤回: '[Recalled]',
            暂无消息: 'No messages yet', 暂无可私信用户: 'No contacts yet',
            搜索好友或群聊: 'Search friends or groups…', 搜索用户: 'Search users…',
            探索: 'Explore', 动态: 'Feed', 全部: 'All', 热门: 'Hot', 最新: 'Latest',
            深色模式: 'Dark Mode', 浅色模式: 'Light Mode',
            账号安全: 'Account', 隐私: 'Privacy', 外观: 'Appearance',
            通知设置: 'Notifications', 存储: 'Storage', 辅助: 'Accessibility',
            语言: 'Language', 关于: 'About',
            绑定邮箱: 'Bind Email', 当前邮箱: 'Current Email', 已验证: 'Verified', 未绑定: 'Not bound',
            更换: 'Change', 立即绑定: 'Bind Now', 修改密码: 'Change Password',
            已绑定邮箱: 'Email bound for login and recovery', 未绑定邮箱: 'No email bound',
            修改后所有设备将重新登录: 'All devices will be logged out',
            当前密码: 'Current Password', 新密码: 'New Password', 确认密码: 'Confirm Password',
            更新密码: 'Update Password', 展示ID: 'Display ID', 谁可以加好友: 'Who can add you',
            所有人: 'Everyone', 好友的好友: 'Friends of friends', 仅通过链接: 'Invite only',
            开发者: 'Developer', 联系邮箱: 'Email', 技术栈: 'Tech Stack',
            后端: 'Backend', 前端: 'Frontend', 邮件服务: 'Mail Service', 部署平台: 'Deployment',
            使用条款与免责声明: 'Terms & Disclaimer', 第三方资源: 'Third-Party Resources',
            头像生成: 'Avatar Generator', 图标库: 'Icon Library', 视频素材: 'Video Assets', 更新日志: 'Changelog',
            注册时间: 'Registered', 最后上线: 'Last Seen', 活跃天数: 'Active Days',
            语言设置: 'Language', 语言描述: 'Select display language',
            语言重启提示: 'Page will refresh after switching',
            更多语言敬请期待: 'More languages coming soon',
            创建群组: '+ Create Group', 加入: 'Join', 已加入: 'Joined', 退出群聊: 'Leave',
            查看管理: 'Manage', 解散: 'Disband',
        };

        function _lang() { try { return localStorage.getItem('YuNi_Lang') || 'zh-CN'; } catch(e) { return 'zh-CN'; } }
        function _locale() { return _lang() === 'en' ? 'en-US' : 'zh-CN'; }
        function t(k) { var d = I18N['en']; return (_lang() === 'en' && d && d[k]) ? d[k] : k; }
        function setLang(code) {
            try { localStorage.setItem('YuNi_Lang', code); } catch(e) {}
            location.reload();
        }
        function translatePage() {
            document.querySelectorAll('[data-i18n]').forEach(function(el) { el.textContent = t(el.getAttribute('data-i18n')); });
            document.querySelectorAll('[data-i18n-placeholder]').forEach(function(el) { el.placeholder = t(el.getAttribute('data-i18n-placeholder')); });
        }
        function _updateSettingsTabs() {
            document.querySelectorAll('.settings-tab').forEach(function(el) {
                var k = el.getAttribute('data-section');
                var map = { account: '账号安全', privacy: '隐私', appearance: '外观', notifications: '通知设置', storage: '存储', accessibility: '辅助', language: '语言' };
                if (k && map[k]) el.textContent = t(map[k]);
            });
        }

        function switchSettingsTab(section, el) {
            currentSettingsTab = section;
            document.querySelectorAll('.settings-tab').forEach(i => i.classList.remove('active'));
            if (el) el.classList.add('active');
            const container = document.getElementById('settings-content');
            if (!container) return;
            switch (section) {
                case 'account': renderAccountSection(container); break;
                case 'privacy': renderPrivacySection(container); break;
                case 'appearance': renderAppearanceSection(container); break;
                case 'notifications': renderNotificationsSection(container); break;
                case 'storage': renderStorageSection(container); break;
                case 'accessibility': renderAccessibilitySection(container); break;
                case 'language': renderLanguageSection(container); break;
            }
        }

        function tog(key, label) {
            return `<div class="settings-row">
                <div><div class="s-label">${label}</div></div>
                <button class="settings-toggle ${getSetting(key) === 'true' ? 'on' : ''}" id="tog-${key}" onclick="toggleSet('${key}')"></button>
            </div>`;
        }
        function toggleSet(key) {
            if (key === 'show_online_live') { labState.show_online = !labState.show_online; saveLab(); document.getElementById('tog-' + key).classList.toggle('on', labState.show_online); return; }
            if (key === 'dnd_live') { labState.dnd = !labState.dnd; dndOn = labState.dnd; updateDNDUI(); saveLab(); document.getElementById('tog-' + key).classList.toggle('on', labState.dnd); return; }
            const cur = getSetting(key) === 'true';
            setSetting(key, cur ? 'false' : 'true');
            const btn = document.getElementById('tog-' + key);
            if (btn) btn.classList.toggle('on', !cur);
        }
        function selectRow(label, hint, key, opts) {
            const cur = getSetting(key);
            return `<div class="settings-row">
                <div><div class="s-label">${label}</div><div class="s-hint">${hint}</div></div>
                <select id="sel-${key}" onchange="setSetting('${key}',this.value)" style="padding:6px 12px;border-radius:10px;border:1.5px solid var(--glass-border);background:var(--bg);font-size:13px;font-family:inherit;">
                    ${opts.map(o => `<option value="${o.v}" ${cur === o.v ? 'selected' : ''}>${o.t}</option>`).join('')}
                </select>
            </div>`;
        }

        // -- Account security (26 features) -----------------------
        function renderAccountSection(ct) {
            if (_emailInfoCache) {
                _renderAccountHTML(ct, _emailInfoCache);
                (async () => {
                    try {
                        const r = await fetch(`${API}/profile/email?_=${Date.now()}`, { headers: authHeaders(), cache: 'no-store' });
                        if (r.ok) {
                            const fresh = await r.json();
                            _emailInfoCache = fresh;
                            _renderAccountHTML(ct, _emailInfoCache);
                        }
                    } catch (e) {}
                })();
            } else {
                (async () => {
                    try {
                        const r = await fetch(`${API}/profile/email?_=${Date.now()}`, { headers: authHeaders(), cache: 'no-store' });
                        if (r.ok) _emailInfoCache = await r.json();
                    } catch (e) {}
                    _renderAccountHTML(ct, _emailInfoCache || { email: '', email_verified: false, display_id: '', uid: '', nickname: '' });
                })();
            }
        }
        function _renderAccountHTML(ct, emailInfo) {
            const hasEmail = emailInfo.email && emailInfo.email_verified;
            const me = users[curUser] || {};
            const createdTime = me.created_at ? new Date(me.created_at * 1000).toLocaleString(_locale()) : '—';
            const lastSeen = me.last_seen ? new Date(me.last_seen * 1000).toLocaleString(_locale()) : '—';
            ct.innerHTML = `<h2 class="settings-section-title"> 账号安全</h2>
            <div class="settings-card">
                <h4> 绑定邮箱</h4>
                <div class="s-desc">${hasEmail ? '已绑定邮箱，可用于登录和找回密码' : '未绑定邮箱，建议立即绑定'}</div>
                <div class="settings-row">
                    <div><div class="s-label">当前邮箱</div>
                    <div class="s-hint">${hasEmail ? emailInfo.email + ' <span class="settings-badge ok">已验证</span>' : '<span class="settings-badge warn">未绑定</span>'}</div></div>
                    <button class="settings-btn ${hasEmail ? 'ghost' : 'primary'}" onclick="${hasEmail ? 'showChangeEmail()' : 'showBindEmail()'}">${hasEmail ? '更换' : '立即绑定'}</button>
                </div>${hasEmail ? `
                <div class="settings-row" id="change-email-row" style="display:none;"><div style="width:100%;">
                    <div class="settings-code-row" style="margin-top:6px;"><input type="email" id="new-email-input" placeholder="新邮箱地址"><button class="settings-btn primary" onclick="sendChangeEmailCode()">发送验证码</button></div>
                    <div class="settings-code-row" style="margin-top:8px;"><input class="verification-code-input" inputmode="numeric" pattern="[0-9]*" type="text" id="change-email-code" placeholder="输入 6 位验证码" maxlength="6" autocomplete="one-time-code"><button class="settings-btn primary" onclick="confirmChangeEmail()">确认更换</button></div>
                </div></div>` : `
                <div class="settings-row" id="bind-email-row" style="display:none;"><div style="width:100%;">
                    <div class="settings-code-row" style="margin-top:6px;"><input type="email" id="bind-email-input" placeholder="要绑定的邮箱"><button class="settings-btn primary" onclick="sendBindEmailCode()">发送验证码</button></div>
                    <div class="settings-code-row" style="margin-top:8px;"><input class="verification-code-input" inputmode="numeric" pattern="[0-9]*" type="text" id="bind-email-code" placeholder="输入 6 位验证码" maxlength="6" autocomplete="one-time-code"><button class="settings-btn primary" onclick="confirmBindEmail()">确认绑定</button></div>
                </div></div>`}
            </div>
            <div class="settings-card password-settings" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other">
                <h4> 修改密码</h4>
                <div class="s-desc">修改后所有设备将重新登录</div>
                <div class="settings-row"><div class="s-label">当前密码</div><input type="password" id="old-pwd" name="settings-current-secret" autocomplete="one-time-code" readonly data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" onfocus="this.removeAttribute('readonly')" onblur="this.setAttribute('readonly','')" placeholder="输入当前密码"></div>
                <div class="settings-row"><div class="s-label">新密码</div><input type="password" id="new-pwd" name="settings-new-secret" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" placeholder="至少6位"></div>
                <div class="settings-row"><div class="s-label">确认密码</div><input type="password" id="new-pwd2" name="settings-confirm-secret" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" placeholder="再次输入"></div>
                <button class="settings-btn primary" onclick="changePassword()" style="margin-top:8px;">更新密码</button>
            </div>
            <div class="settings-card">
                <h4> 屿你 Passkey</h4>
                <div class="s-desc">使用手机指纹、面容或 Windows Hello 安全登录屿你</div>
                <div id="passkey-list" class="passkey-list"><div class="s-hint">正在加载...</div></div>
                <button class="settings-btn primary" onclick="addPasskey()" style="margin-top:10px;">创建屿你 Passkey</button>
            </div>
            <div class="settings-card">
                <h4> 账号信息</h4>
                <div class="settings-row"><div class="s-label">数字 ID</div><div style="font-size:13px;color:var(--text-2);">${publicUserId(curUser)}</div></div>
                <div class="settings-row"><div class="s-label">昵称</div><div style="font-size:13px;color:var(--text-2);">${emailInfo.nickname || '—'}</div></div>
                <div class="settings-row"><div class="s-label">注册时间</div><div style="font-size:13px;color:var(--text-2);">${createdTime}</div></div>
                <div class="settings-row"><div class="s-label">最后在线</div><div style="font-size:13px;color:var(--text-2);">${lastSeen}</div></div>
                <div class="settings-row"><div class="s-label">账号角色</div><div style="font-size:13px;color:var(--text-2);">${me.role === 'admin' ? ' 管理员' : ' 岛民'}</div></div>
            </div>
            <div class="settings-card">
                <h4> 安全设置</h4>
                ${tog('acc_two_factor', '二次验证 (开发中)')}
                ${tog('acc_login_notify', '新设备登录提醒')}
                <div class="settings-row"><div><div class="s-label">登录设备管理</div><div class="s-hint">查看和管理已登录设备</div></div><button class="settings-btn ghost" onclick="toast('功能开发中','warn')">查看</button></div>
                <div class="settings-row"><div><div class="s-label">登录历史</div><div class="s-hint">最近10次登录记录</div></div><button class="settings-btn ghost" onclick="toast('功能开发中','warn')">查看</button></div>
                ${selectRow('登录过期时间', '', 'acc_session_ttl', [{v:'7d',t:'7天'},{v:'30d',t:'30天'},{v:'90d',t:'90天'},{v:'never',t:'永不过期'}])}
            </div>
            <div class="settings-card">
                <h4> 危险操作</h4>
                <div class="s-desc">以下操作不可逆，请谨慎使用</div>
                <div class="settings-row"><div class="s-label">导出我的数据</div><button class="settings-btn ghost" onclick="exportMyData()"> 导出 JSON</button></div>
                <div class="settings-row"><div class="s-label">注销账号</div><button class="settings-btn danger" onclick="deleteAccount()">永久注销</button></div>
            </div>
            <div class="settings-card">
                <h4> 活动统计</h4>
                ${tog('acc_activity_log', '记录账号活动日志')}
                <div class="settings-row"><div><div class="s-label">活跃天数</div><div class="s-hint">最近30天登录天数</div></div><div style="font-size:14px;font-weight:700;" id="stat-active-days">—</div></div>
                <div class="settings-row"><div><div class="s-label">总发布帖子</div></div><div style="font-size:14px;font-weight:700;" id="stat-my-posts">—</div></div>
                <button class="settings-btn ghost" onclick="refreshAccountStats()" style="margin-top:8px;"> 刷新统计</button>
            </div>
            <div class="settings-card">
                <h4> 数字 ID 管理</h4>
                <div class="s-desc">8 位数字 ID 是你在平台上的唯一搜索标识</div>
                <div class="settings-row" style="align-items:center;">
                    <div><div class="s-label">当前数字 ID</div><div class="s-hint" id="current-display-id">${publicUserId(curUser)}</div></div>
                    <button class="settings-btn ghost" onclick="showChangeDisplayId()">修改</button>
                </div>
                <div class="settings-row" id="change-did-row" style="display:none;"><div style="width:100%;">
                    <div style="display:flex;gap:8px;"><input type="text" id="new-display-id" placeholder="4-16位字母或数字" maxlength="16"><button class="settings-btn primary" onclick="changeDisplayId()">确认</button></div>
                </div></div>
            </div>
            <div class="settings-card">
                <h4> 消息与交互偏好</h4>
                ${tog('quick_emoji', '快捷表情回复')}
                ${tog('show_typing_indicator', '显示输入状态')}
                ${tog('double_click_reply', '双击消息回复')}
                ${tog('confirm_before_exit', '退出前确认')}
                ${tog('auto_away', '自动离开状态')}
            </div>`;
            setTimeout(() => {
                var e = document.getElementById('stat-my-posts');
                if (e) e.textContent = (allPosts.filter(function(p) { return p.author === curUser; }).length || '0').toString();
                loadPasskeys();
            }, 50);
        }

        function passkeyB64ToBytes(value) {
            const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
            const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
            const binary = atob(padded);
            return Uint8Array.from(binary, char => char.charCodeAt(0));
        }
        function passkeyBytesToB64(value) {
            const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            let binary = '';
            bytes.forEach(byte => { binary += String.fromCharCode(byte); });
            return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
        }
        function registrationCredentialJSON(credential) {
            return {
                id: credential.id, rawId: passkeyBytesToB64(credential.rawId), type: credential.type,
                authenticatorAttachment: credential.authenticatorAttachment || null,
                clientExtensionResults: credential.getClientExtensionResults(),
                response: {
                    attestationObject: passkeyBytesToB64(credential.response.attestationObject),
                    clientDataJSON: passkeyBytesToB64(credential.response.clientDataJSON),
                    transports: typeof credential.response.getTransports === 'function' ? credential.response.getTransports() : [],
                },
            };
        }
        function formatPasskeyTime(timestamp) {
            return timestamp ? new Date(timestamp * 1000).toLocaleString(_locale()) : '尚未使用';
        }
        async function loadPasskeys() {
            const list = document.getElementById('passkey-list');
            if (!list) return;
            try {
                const response = await fetch(`${API}/passkeys`, { headers: authHeaders() });
                const result = await response.json();
                if (!response.ok) throw new Error(result.msg || '加载失败');
                if (!result.passkeys.length) {
                    list.innerHTML = '<div class="passkey-empty">尚未创建屿你 Passkey</div>';
                    return;
                }
                list.innerHTML = result.passkeys.map(item => `<div class="passkey-item">
                    <div class="passkey-item-icon" aria-hidden="true">●</div>
                    <div class="passkey-item-copy"><div class="s-label">${escapeHtml(item.name)}</div><div class="s-hint">最近使用：${formatPasskeyTime(item.last_used_at)}</div></div>
                    <button class="settings-btn danger" onclick="deletePasskey('${item.id}')">删除</button>
                </div>`).join('');
            } catch (error) { list.innerHTML = '<div class="passkey-empty">暂时无法加载屿你 Passkey</div>'; }
        }
        async function addPasskey() {
            if (!window.PublicKeyCredential || !navigator.credentials) return toast('当前浏览器不支持 Passkey', 'warn');
            try {
                const response = await fetch(`${API}/passkeys/register/options`, { method: 'POST', headers: authHeaders() });
                const options = await response.json();
                if (!response.ok) throw new Error(options.msg || '无法创建屿你 Passkey');
                options.challenge = passkeyB64ToBytes(options.challenge);
                options.user.id = passkeyB64ToBytes(options.user.id);
                if (Array.isArray(options.excludeCredentials)) {
                    options.excludeCredentials = options.excludeCredentials.map(item => ({ ...item, id: passkeyB64ToBytes(item.id) }));
                }
                const credential = await navigator.credentials.create({ publicKey: options });
                const verify = await fetch(`${API}/passkeys/register/verify`, {
                    method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(registrationCredentialJSON(credential))
                });
                const result = await verify.json();
                if (!verify.ok) throw new Error(result.msg || '添加失败');
                toast('屿你 Passkey 已创建', 'success');
                await loadPasskeys();
            } catch (error) {
                if (error?.name !== 'NotAllowedError') toast(error?.message || '创建屿你 Passkey 失败', 'warn');
            }
        }
        async function deletePasskey(credentialId) {
            try {
                const response = await fetch(`${API}/passkeys/${encodeURIComponent(credentialId)}`, { method: 'DELETE', headers: authHeaders() });
                const result = await response.json();
                if (!response.ok) throw new Error(result.msg || '删除失败');
                toast('屿你 Passkey 已删除', 'success');
                await loadPasskeys();
            } catch (error) { toast(error?.message || '删除失败', 'warn'); }
        }
        function showChangeEmail() { const r = document.getElementById('change-email-row'); if (r) r.style.display = 'block'; }
        function showBindEmail() { const r = document.getElementById('bind-email-row'); if (r) r.style.display = 'block'; }
        async function sendChangeEmailCode() {
            const email = document.getElementById('new-email-input').value.trim();
            if (!email) return toast('请输入新邮箱', 'warn');
            try {
                const r = await fetch(`${API}/profile/email/change`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ new_email: email }) });
                const d = await r.json(); toast(d.msg || '已发送', d.status === 'success' ? 'success' : 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        async function confirmChangeEmail() {
            const email = document.getElementById('new-email-input').value.trim(), code = document.getElementById('change-email-code').value.trim();
            if (!email || !code) return toast('请填写完整', 'warn');
            try {
                const r = await fetch(`${API}/profile/email/verify`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ new_email: email, code }) });
                const d = await r.json();
                if (d.status === 'success') { _emailInfoCache = null; toast('邮箱已更换', 'success'); switchSettingsTab('account', document.querySelector('.settings-tab[data-section="account"]')); }
                else toast(d.msg, 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        async function sendBindEmailCode() {
            const email = document.getElementById('bind-email-input').value.trim();
            if (!email) return toast('请输入邮箱', 'warn');
            try {
                const r = await fetch(`${API}/profile/email/bind`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
                const d = await r.json(); toast(d.msg || '已发送', d.status === 'success' ? 'success' : 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        async function confirmBindEmail() {
            const email = document.getElementById('bind-email-input').value.trim(), code = document.getElementById('bind-email-code').value.trim();
            if (!email || !code) return toast('请填写完整', 'warn');
            try {
                const r = await fetch(`${API}/profile/email/bind-verify`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code }) });
                const d = await r.json();
                if (d.status === 'success') { _emailInfoCache = null; toast('邮箱已绑定', 'success'); switchSettingsTab('account', document.querySelector('.settings-tab[data-section="account"]')); }
                else toast(d.msg, 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        async function changePassword() {
            const oldPwd = document.getElementById('old-pwd').value, newPwd = document.getElementById('new-pwd').value, newPwd2 = document.getElementById('new-pwd2').value;
            if (!oldPwd || !newPwd || !newPwd2) return toast('请填写完整信息', 'warn');
            if (newPwd !== newPwd2) return toast('两次新密码不一致', 'warn');
            if (newPwd.length < 6) return toast('新密码至少6位', 'warn');
            try {
                const r = await fetch(`${API}/profile/password`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ old_pass: oldPwd, new_pass: newPwd }) });
                const d = await r.json();
                if (d.status === 'success') { toast('密码已更新，请重新登录', 'success'); setTimeout(() => doLogout(), 1500); }
                else toast(d.msg || '修改失败', 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        function exportMyData() {
            const me = users[curUser] || {};
            const myposts = allPosts.filter(p => p.author === curUser);
            const data = { user: me, posts: myposts, friends: myFriends, exported_at: new Date().toISOString() };
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `yuni_export_${curUser}.json`; a.click();
            toast('数据已导出', 'success');
        }
        async function deleteAccount() {
            if (!confirm(' 确定永久注销账号吗？\n\n所有数据将被删除且无法恢复！')) return;
            if (!confirm('再次确认：此操作不可逆！')) return;
            try {
                const r = await fetch(`${API}/profile/delete`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ uid: curUser }) });
                const d = await r.json();
                if (d.status === 'success') { toast('账号已注销', 'success'); setTimeout(() => doLogout(), 1500); }
                else toast(d.msg || '注销失败', 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }

        function showChangeDisplayId() { document.getElementById('change-did-row').style.display = 'block'; }
        async function changeDisplayId() {
            const ndid = document.getElementById('new-display-id').value.trim();
            if (!/^\d{8}$/.test(ndid)) return toast('数字 ID 必须是 8 位数字', 'warn');
            try {
                const r = await fetch(`${API}/profile/update`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ display_id: ndid }) });
                const d = await r.json();
                if (d.status === 'success') { toast('数字 ID 已更新', 'success'); await syncUsers(); switchSettingsTab('account', document.querySelector('.settings-tab[data-section="account"]')); }
                else toast(d.msg || '修改失败', 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }
        function refreshAccountStats() {
            document.getElementById('stat-my-posts').textContent = allPosts.filter(p => p.author === curUser).length || '0';
            const me = users[curUser] || {};
            const created = me.created_at || 0;
            const daysSince = created ? Math.max(1, Math.floor((Date.now()/1000 - created) / 86400)) : 1;
            document.getElementById('stat-active-days').textContent = daysSince + ' 天';
            toast('统计已刷新', 'success');
        }

        // -- Privacy settings -----------------------
        function renderPrivacySection(ct) {
            ct.innerHTML = `<h2 class="settings-section-title"> 隐私设置</h2>
            <div class="settings-card"><h4>在线状态</h4><div class="s-desc">控制其他用户能否看到你的在线状态</div>
                <div class="settings-row"><div><div class="s-label">显示在线状态</div></div><button class="settings-toggle ${labState.show_online ? 'on' : ''}" id="tog-show_online_live" onclick="toggleSet('show_online_live')"></button></div>
                ${tog('show_last_seen', '显示最后在线时间')}
            </div>
            <div class="settings-card"><h4>勿扰模式</h4><div class="s-desc">开启后静默所有通知</div>
                <div class="settings-row"><div><div class="s-label">勿扰模式</div></div><button class="settings-toggle ${labState.dnd ? 'on' : ''}" id="tog-dnd_live" onclick="toggleSet('dnd_live')"></button></div>
                <div class="settings-row"><div class="s-label">免打扰时段</div><div style="display:flex;gap:8px;align-items:center;"><input type="time" id="dnd-start" value="${getSetting('dnd_start')}" onchange="setSetting('dnd_start',this.value)" style="width:120px;padding:6px 10px;border-radius:10px;border:1.5px solid var(--glass-border);background:var(--bg);font-size:13px;"><span style="font-size:12px;color:var(--text-3);">至</span><input type="time" id="dnd-end" value="${getSetting('dnd_end')}" onchange="setSetting('dnd_end',this.value)" style="width:120px;padding:6px 10px;border-radius:10px;border:1.5px solid var(--glass-border);background:var(--bg);font-size:13px;"></div></div>
            </div>
            <div class="settings-card"><h4>互动权限</h4><div class="s-desc">控制谁能与你互动</div>
                ${selectRow('默认帖子可见范围', '新帖子的默认可见设置', 'default_privacy', [{v:'public',t:'所有人可见'},{v:'friends',t:'仅好友可见'},{v:'private',t:'仅自己可见'}])}
                ${selectRow('谁可以发私信', '', 'dm_permission', [{v:'everyone',t:'所有人'},{v:'friends',t:'仅好友'},{v:'none',t:'关闭私信'}])}
                ${selectRow('谁可以加好友', '', 'add_friend_permission', [{v:'everyone',t:'所有人'},{v:'friends',t:'好友的好友'},{v:'invite',t:'仅通过链接'}])}
            </div>
            <div class="settings-card"><h4>可见性</h4><div class="s-desc">管理你在平台上的可见范围</div>
                ${tog('search_visible', '允许通过搜索找到我')}
                ${selectRow('个人资料可见范围', '', 'profile_visible', [{v:'everyone',t:'所有人'},{v:'friends',t:'仅好友'},{v:'none',t:'完全隐藏'}])}
                ${tog('read_receipt', '发送已读回执')}
                ${tog('prv_hide_online_status', '匿名浏览模式')}
                ${tog('prv_location_hidden', '隐藏地理位置')}
            </div>
            <div class="settings-card"><h4>内容隐私</h4><div class="s-desc">控制你的互动内容的可见性</div>
                ${tog('prv_hide_likes', '隐藏我的点赞列表')}
                ${tog('prv_hide_comments', '隐藏我的评论列表')}
                ${tog('prv_hide_collections', '隐藏我的收藏列表')}
                ${tog('share_confirm', '分享前确认')}
            </div>
            <div class="settings-card"><h4>屏蔽管理</h4><div class="s-desc">管理已屏蔽的用户列表</div>
                <div class="settings-row"><div class="s-label">已屏蔽用户</div><button class="settings-btn ghost" onclick="openModal('m-block-list');renderBlockList()">查看列表</button></div>
            </div>`;
            setTimeout(() => {
                ['search_visible','show_last_seen','read_receipt','prv_hide_online_status','prv_location_hidden','prv_hide_likes','prv_hide_comments','prv_hide_collections','share_confirm'].forEach(k => {
                    const b = document.getElementById('tog-' + k); if (b) b.classList.toggle('on', getSetting(k) !== 'false');
                });
            }, 50);
        }

        // -- Appearance settings -----------------------
        function renderAppearanceSection(ct) {
            const isDark = document.body.classList.contains('dark');
            const pro = currentUserIsPro();
            ct.innerHTML = `<h2 class="settings-section-title"> 外观设置</h2>
            <div class="settings-card"><h4>主题</h4><div class="s-desc">选择你喜欢的界面风格</div>
                <div class="settings-row"><div><div class="s-label">深色模式</div><div class="s-hint">切换深色/浅色界面</div></div><button class="settings-toggle ${isDark ? 'on' : ''}" id="toggle-dark" onclick="toggleDarkMode()"></button></div>
                <div class="settings-row"><div><div class="s-label">跟随系统</div><div class="s-hint">根据系统自动切换</div></div><button class="settings-toggle ${localStorage.getItem('theme_auto')==='1'?'on':''}" id="toggle-theme-auto" onclick="toggleThemeAuto()"></button></div>
                <div class="settings-row"><div><div class="s-label">萌系字体</div><div class="s-hint">全局切换可爱字体风格</div></div><button class="settings-toggle ${labState.font_cute ? 'on' : ''}" id="tog-lab-font_cute" onclick="toggleLabSet('font_cute')"></button></div>
                <div class="settings-row"><div><div class="s-label">背景音乐</div><div class="s-hint">播放页面背景音乐</div></div><button class="settings-toggle ${labState.bg_music !== false ? 'on' : ''}" id="tog-lab-bg_music" onclick="toggleLabSet('bg_music')"></button></div>
            </div>
            <div class="settings-card"><h4>壁纸与背景</h4><div class="s-desc">自定义探索页面的视觉背景</div>
                <div class="settings-row"><div><div class="s-label">动态壁纸</div><div class="s-hint">探索页显示视频背景</div></div><button class="settings-toggle ${labState.wallpaper?'on':''}" id="toggle-dybg" onclick="toggleDyBg()"></button></div>
                <div class="settings-row pro-media-row"><div><div class="s-label">本地背景 ${pro ? '<span class="pro-inline-label">PRO</span>' : ''}</div><div class="s-hint">图片或视频只保存在当前设备</div></div><button class="settings-btn ${pro ? 'primary' : 'ghost'}" onclick="${pro ? "document.getElementById('pro-background-file').click()" : "window.location.href='https://yuniapp.uk/pro/?return_to=https%3A%2F%2Faccount.yuniapp.uk%2Fpanel'"}">${pro ? '选择文件' : '升级 Pro'}</button><input id="pro-background-file" type="file" accept="image/*,video/*" hidden onchange="chooseProLocalMedia('background',this)"></div>
                <div class="settings-row pro-media-row"><div><div class="s-label">本地背景音乐 ${pro ? '<span class="pro-inline-label">PRO</span>' : ''}</div><div class="s-hint">音频只保存在当前设备</div></div><button class="settings-btn ${pro ? 'primary' : 'ghost'}" onclick="${pro ? "document.getElementById('pro-music-file').click()" : "window.location.href='https://yuniapp.uk/pro/?return_to=https%3A%2F%2Faccount.yuniapp.uk%2Fpanel'"}">${pro ? '选择文件' : '升级 Pro'}</button><input id="pro-music-file" type="file" accept="audio/*" hidden onchange="chooseProLocalMedia('music',this)"></div>
            </div>`;
        }
        function toggleDarkMode() {
            document.body.classList.toggle('dark');
            const isDark = document.body.classList.contains('dark');
            localStorage.setItem('theme', isDark ? 'dark' : 'light');
            const btn = document.getElementById('toggle-dark');
            if (btn) btn.classList.toggle('on', isDark);
        }
        function toggleThemeAuto() {
            const nv = localStorage.getItem('theme_auto') !== '1' ? '1' : '0';
            localStorage.setItem('theme_auto', nv);
            document.getElementById('toggle-theme-auto').classList.toggle('on', nv === '1');
            if (nv === '1') { const mq = window.matchMedia('(prefers-color-scheme: dark)'); document.body.classList.toggle('dark', mq.matches); }
            if (nv === '1') toast('已开启跟随系统', 'success');
        }
        function toggleDyBg() {
            const wallpaperOn = labState.wallpaper === true || labState.wallpaper === 'true';
            labState.wallpaper = !wallpaperOn;
            document.getElementById('toggle-dybg').classList.toggle('on', labState.wallpaper);
            saveLab(); applyLab();
            toast(labState.wallpaper ? '动态壁纸已开启' : '动态壁纸已关闭', 'success');
        }
        // -- Notification management (22 features) -----------------------
        function renderNotificationsSection(ct) {
            ct.innerHTML = `<h2 class="settings-section-title"> 通知管理</h2>
            <div class="settings-card"><h4>提醒方式</h4>
                ${tog('desktop_notify', '桌面通知')}
                ${tog('sound_notify', '声音提醒')}
                ${tog('welcome_sound', '登录欢迎音效')}
                ${tog('notify_preview', '通知内容预览')}
                ${tog('haptic_feedback', '触觉反馈(移动端)')}
            </div>
            <div class="settings-card"><h4>通知类型</h4>
                ${tog('dm_notify', '私信提醒')}
                ${tog('fr_notify', '好友申请提醒')}
                ${tog('interact_notify', '评论/点赞提醒')}
                ${tog('mention_notify', '@提到提醒')}
                ${tog('group_notify', '群组消息提醒')}
                ${tog('system_notify', '系统公告提醒')}
            </div>
            <div class="settings-card"><h4>通知偏好</h4>
                ${tog('notify_grouping', '智能分组通知')}
                ${tog('notify_badge', '应用角标显示')}
                ${tog('notify_daily_digest', '每日通知摘要')}
                ${tog('notify_vibrate', '振动反馈')}
                ${selectRow('免打扰模式', '', 'notify_dnd_mode', [{v:'off',t:'关闭'},{v:'smart',t:'智能免打扰'},{v:'always',t:'始终免打扰'},{v:'night',t:'仅夜间'}])}
            </div>
            <div class="settings-card"><h4>清空通知</h4><div class="s-desc">清空后不可恢复</div>
                <div class="settings-row"><div class="s-label">互动通知</div><button class="settings-btn ghost" onclick="clearNotifs('interact')">清空</button></div>
                <div class="settings-row"><div class="s-label">系统通知</div><button class="settings-btn ghost" onclick="clearNotifs('system')">清空</button></div>
                <div class="settings-row"><div class="s-label">全部通知</div><button class="settings-btn danger" onclick="clearNotifs('all')">全部清空</button></div>
            </div>`;
            ['desktop_notify','sound_notify','welcome_sound','notify_preview','haptic_feedback','dm_notify','fr_notify','interact_notify','mention_notify','group_notify','system_notify','notify_grouping','notify_badge','notify_daily_digest','notify_vibrate'].forEach(k => {
                const b = document.getElementById('tog-' + k); if (b) b.classList.toggle('on', getSetting(k) !== 'false');
            });
        }
        async function clearNotifs(type) {
            try {
                const r = await fetch(`${API}/notifications/clear?uid=${curUser}&type=${type}`, { method: 'POST', headers: authHeaders() });
                const d = await r.json();
                toast(d.status === 'success' ? '通知已清空' : (d.msg || '清空失败'), d.status === 'success' ? 'success' : 'warn');
            } catch (e) { toast('网络错误', 'warn'); }
        }

        // -- Storage management (16 features) -----------------------
        function renderStorageSection(ct) {
            let cacheSize = 0;
            try { for (let k in localStorage) { if (localStorage.hasOwnProperty(k)) cacheSize += (localStorage[k].length + k.length) * 2; } } catch (e) {}
            const cacheMB = (cacheSize / 1024 / 1024).toFixed(2);
            let draftCount = 0;
            try { for (let k in localStorage) { if (k.startsWith('YuNi_Draft_')) draftCount++; } } catch (e) {}
            ct.innerHTML = `<h2 class="settings-section-title"> 存储管理</h2>
            <div class="settings-card"><h4>存储概览</h4>
                <div class="settings-row"><div class="s-label">本地缓存</div><div style="font-size:14px;font-weight:700;">${cacheMB} MB</div></div>
                <div class="settings-row"><div class="s-label">草稿数量</div><div style="font-size:14px;">${draftCount} 个</div></div>
            </div>
            <div class="settings-card"><h4>清理选项</h4>
                <div class="settings-row"><div><div class="s-label">清理本地缓存</div><div class="s-hint">保留登录信息和关键设置</div></div><button class="settings-btn ghost" onclick="clearLocalCache()">清理</button></div>
                <div class="settings-row"><div><div class="s-label">清除图片缓存</div><div class="s-hint">清除浏览器缓存的图片</div></div><button class="settings-btn ghost" onclick="clearImageCache()">清除</button></div>
                <div class="settings-row"><div><div class="s-label">清除所有草稿</div><div class="s-hint">删除所有未发布的草稿</div></div><button class="settings-btn ghost" onclick="clearAllDrafts()">清除</button></div>
            </div>
            <div class="settings-card"><h4>媒体设置</h4>
                ${selectRow('图片质量', '', 'image_quality', [{v:'high',t:'高清'},{v:'medium',t:'标准'},{v:'low',t:'省流量'}])}
                ${selectRow('视频自动播放', '', 'video_autoplay', [{v:'always',t:'始终'},{v:'wifi',t:'仅WiFi'},{v:'never',t:'从不'}])}
                ${tog('draft_auto_save', '自动保存草稿')}
                ${tog('image_lazy_load', '图片懒加载')}
                ${tog('gif_autoplay', 'GIF自动播放')}
            </div>
            <div class="settings-card"><h4>数据管理</h4>
                ${tog('str_auto_clean', '自动清理30天前的消息')}
                ${tog('str_offline_mode', '离线模式')}
                ${tog('auto_correct', '输入自动纠错')}
                ${tog('profanity_filter', '脏话过滤')}
                <div class="settings-row"><div><div class="s-label">数据使用统计</div><div class="s-hint">查看存储空间详细使用情况</div></div><button class="settings-btn ghost" onclick="refreshStorageStats()">详情</button></div>
                ${selectRow('缓存上限', '', 'str_cache_limit', [{v:'50',t:'50 MB'},{v:'100',t:'100 MB'},{v:'200',t:'200 MB'},{v:'500',t:'500 MB'}])}
            </div>
            <div class="settings-card"><h4>重置</h4><div class="s-desc">将所有设置恢复为默认值，不影响账号数据</div>
                <button class="settings-btn danger" onclick="resetAllSettings()">恢复默认设置</button>
            </div>`;
            ['image_quality','video_autoplay','str_cache_limit'].forEach(k => { const sel = document.getElementById('sel-' + k); if (sel) sel.value = getSetting(k); });
            ['draft_auto_save','str_auto_clean','str_offline_mode','image_lazy_load','gif_autoplay','auto_correct','profanity_filter'].forEach(k => { const btn = document.getElementById('tog-' + k); if (btn) btn.classList.toggle('on', getSetting(k) !== 'false'); });
        }
        function refreshStorageStats() {
            let cacheSize = 0, draftCount = 0;
            try { for (let k in localStorage) { if (localStorage.hasOwnProperty(k)) cacheSize += (localStorage[k].length + k.length) * 2; if (k.startsWith('YuNi_Draft_')) draftCount++; } } catch (e) {}
            toast(`缓存: ${(cacheSize/1024/1024).toFixed(2)} MB | 草稿: ${draftCount} 个`, 'success');
        }
        function clearLocalCache() {
            const keysToKeep = ['authToken', 'YuNi_User', 'theme', 'theme_auto'];
            const kept = {};
            keysToKeep.forEach(k => { if (localStorage.getItem(k) !== null) kept[k] = localStorage.getItem(k); });
            // also keep YuNi_Set_* keys
            for (let k in localStorage) { if (k.startsWith('YuNi_Set_')) kept[k] = localStorage[k]; }
            localStorage.clear();
            Object.entries(kept).forEach(([k, v]) => localStorage.setItem(k, v));
            toast('缓存已清理', 'success');
            switchSettingsTab('storage', document.querySelector('.settings-tab[data-section="storage"]'));
        }
        function clearImageCache() {
            if ('caches' in window) { caches.keys().then(names => { names.forEach(n => caches.delete(n)); }); }
            toast('图片缓存已清除', 'success');
        }
        function clearAllDrafts() {
            let count = 0;
            for (let k in localStorage) { if (k.startsWith('YuNi_Draft_')) { localStorage.removeItem(k); count++; } }
            toast(count > 0 ? `已清除 ${count} 个草稿` : '没有草稿可清除', 'success');
            switchSettingsTab('storage', document.querySelector('.settings-tab[data-section="storage"]'));
        }
        function resetAllSettings() {
            if (!confirm('确定恢复所有设置为默认值吗？')) return;
            for (let k in localStorage) { if (k.startsWith('YuNi_Set_')) localStorage.removeItem(k); }
            toast('已恢复默认设置', 'success');
            switchSettingsTab('storage', document.querySelector('.settings-tab[data-section="storage"]'));
        }

        // -- Language settings -----------------------------------
        function renderLanguageSection(ct) {
            const cur = _lang();
            const langs = [
                { code: 'zh-CN', flag: '', name: '简体中文', native: '中文' },
                { code: 'en', flag: '', name: 'English', native: 'English' },
            ];
            const rows = langs.map(function(l) {
                var sel = l.code === cur ? '✓' : '';
                return '<div class="lang-option' + (l.code === cur ? ' active' : '') + '" onclick="setLang(\'' + l.code + '\')" style="display:flex;align-items:center;gap:16px;padding:16px 20px;margin-bottom:8px;border-radius:16px;cursor:pointer;transition:all 0.25s var(--ease);background:' + (l.code===cur ? 'var(--accent-s)' : 'rgba(0,0,0,0.03)') + ';border:2px solid ' + (l.code===cur ? 'var(--accent)' : 'transparent') + ';font-size:15px;font-weight:' + (l.code===cur ? '700' : '500') + '">' +
                    '<span style="font-size:28px;">' + l.flag + '</span>' +
                    '<div style="flex:1"><div style="font-weight:600">' + l.name + '</div><div style="font-size:12px;color:var(--text-3);margin-top:2px">' + l.native + '</div></div>' +
                    '<span style="font-size:18px;color:var(--accent)">' + sel + '</span>' +
                '</div>';
            }).join('');
            ct.innerHTML = '<h2 class="settings-section-title">' + t('语言设置') + '</h2>' +
                '<div class="settings-card">' +
                '<div class="s-desc" style="margin-bottom:16px">' + t('语言描述') + '</div>' +
                rows +
                '<div style="font-size:11px;color:var(--text-3);margin-top:12px;text-align:center">' + t('语言重启提示') + '</div>' +
                '<div style="font-size:12px;color:var(--accent);margin-top:8px;text-align:center;font-weight:600">' + t('更多语言敬请期待') + '</div>' +
                '</div>';
        }

        function toggleLabSet(id) {
            labState[id] = !labState[id];
            if (id === 'bg_music') {
                labState.bg_music_v2 = true;
                localStorage.setItem('YuNi_MusicEnabled', labState.bg_music ? '1' : '0');
            }
            const btn = document.getElementById('tog-lab-' + id);
            if (btn) btn.classList.toggle('on', labState[id]);
            saveLab(); applyLab();
        }

        // -- Accessibility features -----------------------
        function renderAccessibilitySection(ct) {
            ct.innerHTML = `<h2 class="settings-section-title"> 辅助功能</h2>
            <div class="settings-card"><h4>交互辅助</h4>
                ${tog('acc_keyboard_shortcuts', '⌨️ 键盘快捷键')}
                ${tog('acc_double_tap_like', ' 双击点赞')}
                ${tog('acc_one_hand_mode', '单手模式')}
                ${tog('quick_emoji', ' 快捷表情菜单')}
                ${tog('double_click_reply', ' 双击消息回复')}
                ${tog('auto_away', '自动离开状态')}
            </div>
            <div class="settings-card"><h4>无障碍</h4>
                ${tog('acc_high_contrast', ' 高对比度模式')}
                ${tog('acc_large_text', ' 大字体辅助')}
                ${tog('acc_sound_vibrate', ' 声音/振动反馈')}
            </div>
            <div class="settings-card"><h4>音视频</h4>
                ${tog('acc_auto_play_video', '视频自动播放')}
                ${tog('gif_autoplay', ' GIF自动播放')}
                ${tog('image_lazy_load', ' 图片懒加载')}
            </div>
            <div class="settings-card"><h4>显示增强</h4>
                ${tog('acc_auto_hide_sidebar', ' 自动隐藏侧栏')}
                ${tog('acc_compact_posts', ' 紧凑帖子列表')}

                ${tog('custom_scrollbar', ' 自定义滚动条')}
                ${tog('text_selection', ' 允许选择文字')}
            </div>
            <div class="settings-card"><h4>内容偏好</h4>
                ${selectRow('评论排序', '', 'comment_sort', [{v:'newest',t:'最新优先'},{v:'oldest',t:'最早优先'},{v:'popular',t:'热门优先'}])}
                ${tog('infinite_scroll', '无限滚动加载')}
                ${tog('confirm_before_exit', '退出前确认')}
                ${tog('auto_correct', '输入自动纠错')}
            </div>`;
            ['acc_keyboard_shortcuts','acc_double_tap_like','acc_one_hand_mode','quick_emoji','double_click_reply','auto_away','acc_high_contrast','acc_large_text','acc_sound_vibrate','acc_auto_play_video','gif_autoplay','image_lazy_load','acc_auto_hide_sidebar','acc_compact_posts','custom_scrollbar','text_selection','infinite_scroll','confirm_before_exit','auto_correct'].forEach(k => {
                const b = document.getElementById('tog-' + k); if (b) b.classList.toggle('on', getSetting(k) === 'true');
            });
            ['comment_sort'].forEach(k => { const s = document.getElementById('sel-' + k); if (s) s.value = getSetting(k); });
        }

        function authHeaders() {
            const token = localStorage.getItem('authToken');
            return token ? { 'Authorization': 'Bearer ' + token } : {};
        }
