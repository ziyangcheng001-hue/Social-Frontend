(function () {
    'use strict';

    if (localStorage.getItem('YuNi_Lang') !== 'en') return;

    const translations = {
        '导航':'Navigation','工具':'Tools','探索动态':'Explore','岛民联结':'Connections','换乘':'Connections','漂流私信':'Messages','信息':'Messages','群组广场':'Groups','排行榜':'Leaderboard','我的岛屿':'My Profile','我的个人资料':'My Profile','设置':'Settings','管理中心':'Admin Center','退出账号':'Log Out','离开岛屿':'Log Out','登出':'Log Out',
        '为你推荐':'For You','分享回响':'Create Post','关闭公告':'Close announcement','今天不再提醒':'Do not remind me again today','互动信息':'Activity','全部':'All','点赞':'Likes','评论':'Comments','提到':'Mentions','好友申请':'Friend Requests','暂无申请':'No requests','我的好友':'My Friends','返回列表':'Back to conversations','消息':'Messages','选择一个对话开始聊天':'Select a conversation to start chatting','建立群组':'Create Group','新建榜单':'New Leaderboard','热度规则':'Scoring Rules','编辑':'Edit','动态':'Posts','好友':'Friends','装修岛屿':'Edit Profile','黑名单':'Blocked Users','我的帖子':'My Posts','喜欢的':'Liked','收藏的':'Saved','创作者中心':'Creator Center','搜索用户 / 帖子…':'Search users or posts...','发送图片':'Send image','发送私信…':'Write a message...','公告标题':'Announcement title','公告内容…':'Announcement content...','搜索用户…':'Search users...','写下这一刻…（输入 @ 可以提到好友）':"What's on your mind? Use @ to mention friends",'给自己起个好名字':'Choose a nickname','自定义你的数字ID':'Choose your display ID','说点什么吧…':'Tell people about yourself...','起个响亮的名字':'Name your group','退出群聊':'Leave group','发送消息…':'Write a message...','搜索好友或群聊…':'Search friends or groups...','新标签名':'New badge name','封禁原因':'Reason for ban','时长(小时,0=永久)':'Duration in hours (0 = permanent)','搜索群组或好友...':'Search groups or friends...','输入违禁词':'Enter a blocked word',
        '账号安全':'Account & Security','隐私':'Privacy','外观':'Appearance','通知':'Notifications','通知设置':'Notifications','存储':'Storage','辅助':'Accessibility','语言':'Language','关于':'About','总用户':'Total Users','总帖子':'Total Posts','总群组':'Total Groups','在线用户':'Online Users','已封禁':'Banned','公告管理':'Announcements','发布公告':'Publish Announcement','置顶公告':'Pinned Announcement','置顶':'Pinned','用户管理':'User Management','群组总览':'Group Overview','加载中':'Loading','违禁词管理':'Blocked Words','显性违禁词':'Explicit Words','隐藏违禁词':'Hidden Words','添加':'Add','没有找到结果':'No results found','账号信息':'Account Information','用户 ID':'User ID','展示 ID':'Display ID','注册时间':'Registered','最后在线':'Last Seen','账号角色':'Account Role','管理员':'Administrator','岛民':'Member','安全设置':'Security','二次验证 (开发中)':'Two-factor Authentication (Coming Soon)','新设备登录提醒':'New Device Login Alerts','登录设备管理':'Login Devices','查看和管理已登录设备':'View and manage signed-in devices','登录历史':'Login History','最近10次登录记录':'Last 10 sign-ins','登录过期时间':'Session Duration','7天':'7 Days','30天':'30 Days','90天':'90 Days','永不过期':'Never Expires','功能开发中':'Coming soon',
        '捕捉灵感':'Create Post','取消':'Cancel','可见范围':'Visibility','所有人可见':'Everyone','仅好友可见':'Friends Only','添加图片':'Add Image','立即发布':'Publish','昵称':'Nickname','个性签名':'Bio','免打扰模式':'Do Not Disturb','已关闭':'Off','保存并生效':'Save Changes','群组名称':'Group Name','正式建立':'Create','群组聊天':'Group Chat','退出':'Leave','发送':'Send','回复':'Reply','分享':'Share','举报':'Report','删除':'Delete','分享帖子':'Share Post','管理面板':'Admin Panel','身份牌设置':'Role Badge','无身份牌':'No Badge','其他身份牌':'Other Badge','添加标签':'Add Tag','保存身份牌':'Save Badge','封禁管理':'Ban Management','封禁':'Ban','解封':'Unban','删除用户':'Delete User','删除该用户':'Delete User','该用户的群组和好友':'User Groups and Friends','查看私信记录':'View Message History',
        '账户安全':'Account & Security','绑定邮箱':'Email Address','当前邮箱':'Current Email','已验证':'Verified','未绑定':'Not Connected','更换':'Change','立即绑定':'Connect Now','修改密码':'Change Password','当前密码':'Current Password','新密码':'New Password','确认密码':'Confirm Password','更新密码':'Update Password','危险操作':'Danger Zone','以下操作不可逆，请谨慎使用':'These actions cannot be undone. Proceed carefully.','导出我的数据':'Export My Data','导出 JSON':'Export JSON','注销账号':'Delete Account','永久注销':'Delete Permanently','活动统计':'Activity Statistics','记录账号活动日志':'Record Account Activity','活跃天数':'Active Days','最近30天登录天数':'Days signed in during the last 30 days','总发布帖子':'Total Posts','刷新统计':'Refresh Statistics','展示ID管理':'Display ID Management','展示ID是你在平台上的唯一可搜索标识，仅可修改一次':'Your display ID is your unique searchable identifier and can only be changed once.','当前展示ID':'Current Display ID','修改':'Change','确认':'Confirm','消息与交互偏好':'Messaging Preferences','快捷表情回复':'Quick Reactions','显示输入状态':'Show Typing Indicator','双击消息回复':'Double-click to Reply','退出前确认':'Confirm Before Exit','自动离开状态':'Automatic Away Status','已绑定邮箱，可用于登录和找回密码':'Your email can be used to sign in and recover your account.','未绑定邮箱，建议立即绑定':'Connect an email for sign-in and account recovery.','修改后所有设备将重新登录':'Changing your password signs you out on every device.','新邮箱地址':'New email address','发送验证码':'Send Code','6位验证码':'6-digit code','确认更换':'Confirm Change','要绑定的邮箱':'Email address','确认绑定':'Confirm Connection','输入当前密码':'Enter current password','至少6位':'At least 6 characters','再次输入':'Enter it again','4-16位字母或数字':'4-16 letters or numbers',
        '隐私设置':'Privacy Settings','在线状态':'Online Status','控制其他用户能否看到你的在线状态':'Control whether other people can see when you are online.','显示在线状态':'Show Online Status','显示最后在线时间':'Show Last Seen','勿扰模式':'Do Not Disturb','开启后静默所有通知':'Silence all notifications when enabled.','免打扰时段':'Quiet Hours','至':'to','互动权限':'Interaction Permissions','控制谁能与你互动':'Control who can interact with you.','默认帖子可见范围':'Default Post Visibility','新帖子的默认可见设置':'Default visibility for new posts.','谁可以发私信':'Who Can Message You','谁可以加好友':'Who Can Add You','所有人':'Everyone','仅好友':'Friends Only','仅自己可见':'Only Me','关闭私信':'No One','好友的好友':'Friends of Friends','仅通过链接':'Invite Link Only','可见性':'Visibility','管理你在平台上的可见范围':'Manage your visibility across the platform.','允许通过搜索找到我':'Allow People to Find Me','个人资料可见范围':'Profile Visibility','完全隐藏':'Hidden','发送已读回执':'Send Read Receipts','匿名浏览模式':'Private Browsing','隐藏地理位置':'Hide Location','内容隐私':'Content Privacy','控制你的互动内容的可见性':'Control who can see your activity.','隐藏我的点赞列表':'Hide My Likes','隐藏我的评论列表':'Hide My Comments','隐藏我的收藏列表':'Hide My Saves','分享前确认':'Confirm Before Sharing','屏蔽管理':'Blocked Users','管理已屏蔽的用户列表':'Manage the people you have blocked.','已屏蔽用户':'Blocked Users','查看列表':'View List',
        '外观设置':'Appearance','主题':'Theme','选择你喜欢的界面风格':'Choose your preferred interface style.','深色模式':'Dark Mode','切换深色/浅色界面':'Switch between dark and light mode.','跟随系统':'Follow System','根据系统自动切换':'Match your system appearance automatically.','萌系字体':'Playful Font','全局切换可爱字体风格':'Use a playful font throughout the app.','背景音乐':'Background Music','播放页面背景音乐':'Play background music.','壁纸与背景':'Wallpaper & Background','自定义探索页面的视觉背景':'Customize the visual background of Explore.','动态壁纸':'Live Wallpaper','探索页显示视频背景':'Show a video background on Explore.',
        '通知管理':'Notifications','提醒方式':'Alert Methods','桌面通知':'Desktop Notifications','声音提醒':'Sound Alerts','登录欢迎音效':'Login Sound','通知内容预览':'Notification Preview','触觉反馈(移动端)':'Haptic Feedback (Mobile)','通知类型':'Notification Types','私信提醒':'Message Alerts','好友申请提醒':'Friend Request Alerts','评论/点赞提醒':'Comment and Like Alerts','@提到提醒':'Mention Alerts','群组消息提醒':'Group Message Alerts','系统公告提醒':'System Alerts','通知偏好':'Notification Preferences','智能分组通知':'Group Notifications','应用角标显示':'App Badge','每日通知摘要':'Daily Digest','振动反馈':'Vibration','关闭':'Off','智能免打扰':'Smart DND','始终免打扰':'Always DND','仅夜间':'Night Only','清空通知':'Clear Notifications','清空后不可恢复':'Cleared notifications cannot be recovered.','互动通知':'Activity Notifications','系统通知':'System Notifications','全部通知':'All Notifications','清空':'Clear','全部清空':'Clear All',
        '存储管理':'Storage','存储概览':'Storage Overview','本地缓存':'Local Cache','草稿数量':'Drafts','清理选项':'Cleanup','清理本地缓存':'Clear Local Cache','保留登录信息和关键设置':'Keep sign-in information and essential settings.','清理':'Clear','清除图片缓存':'Clear Image Cache','清除浏览器缓存的图片':'Remove images stored in the browser cache.','清除':'Clear','清除所有草稿':'Delete All Drafts','删除所有未发布的草稿':'Delete every unpublished draft.','媒体设置':'Media','图片质量':'Image Quality','视频自动播放':'Video Autoplay','自动保存草稿':'Auto-save Drafts','图片懒加载':'Lazy-load Images','GIF自动播放':'Autoplay GIFs','数据管理':'Data','自动清理30天前的消息':'Delete Messages After 30 Days','离线模式':'Offline Mode','输入自动纠错':'Autocorrect','脏话过滤':'Profanity Filter','数据使用统计':'Data Usage','查看存储空间详细使用情况':'View a detailed storage breakdown.','详情':'Details','缓存上限':'Cache Limit','重置':'Reset','将所有设置恢复为默认值，不影响账号数据':'Restore all settings without affecting account data.','恢复默认设置':'Restore Defaults',
        '语言设置':'Language','简体中文':'Simplified Chinese','中文':'Chinese','选择显示语言':'Choose the interface language','切换后页面将自动刷新':'The page refreshes after switching','更多语言敬请期待':'More languages coming soon',
        '开发者':'Developer','架构 & 全栈开发':'Architecture & Full-stack Development','联系邮箱':'Contact Email','技术栈':'Technology','后端':'Backend','前端':'Frontend','邮件服务':'Email Service','部署平台':'Deployment','使用条款与免责声明':'Terms & Disclaimer','第三方资源':'Third-party Resources','头像生成':'Avatar Generation','图标库':'Icon Library','视频素材':'Video Assets','更新日志':'Changelog','法律与政策':'Legal & Policies','用户协议':'Terms of Service','隐私政策':'Privacy Policy','社区公约':'Community Guidelines','查看':'View','反馈与建议':'Feedback','邮件反馈':'Email Feedback','发送邮件':'Send Email','问题反馈':'Report a Problem',
        '辅助功能':'Accessibility','交互辅助':'Interaction','键盘快捷键':'Keyboard Shortcuts','双击点赞':'Double-click to Like','单手模式':'One-handed Mode','快捷表情菜单':'Quick Reaction Menu','无障碍':'Accessibility','高对比度模式':'High Contrast','大字体辅助':'Large Text','声音/振动反馈':'Sound / Vibration Feedback','音视频':'Audio & Video','显示增强':'Display','自动隐藏侧栏':'Auto-hide Sidebar','紧凑帖子列表':'Compact Post List','允许选择文字':'Allow Text Selection','内容偏好':'Content Preferences','评论排序':'Comment Order','帖子排序':'Post Order','最新优先':'Newest First','最早优先':'Oldest First','热门优先':'Most Popular','最新发布':'Newest','最受欢迎':'Most Popular','随机推荐':'Random','默认':'Default','扁平':'Flat','浮起':'Elevated','慢速':'Slow','标准':'Standard','快速':'Fast','淡入淡出':'Fade','滑动':'Slide','无动画':'None','单列':'One Column','双列瀑布流':'Two Columns','三列':'Three Columns','紧凑':'Compact','宽松':'Comfortable','高清':'High','省流量':'Data Saver','始终':'Always','仅WiFi':'Wi-Fi Only','从不':'Never'
    };

    const excluded = '#feed-list,#chat-messages,#chat-list,#group-list,#search-results,#friend-list,#interaction-list,#profile-posts,#adm-groups-list,#adm-friends-list,#adm-bw-list,[data-user-content]';
    const clean = value => value.replace(/[✦＋+↩➤ℹ️⌨️]/gu, '').trim().replace(/[▾：:]$/u, '').trim();
    function translateTextNode(node) {
        const parent = node.parentElement;
        if (!parent || (parent.closest(excluded) && !parent.matches('.sr-empty')) || ['SCRIPT','STYLE','TEXTAREA'].includes(parent.tagName)) return;
        const raw = node.nodeValue;
        const key = clean(raw);
        let match = key.match(/^(\d+)\s*天$/);
        if (match) {
            node.nodeValue = raw.replace(key, match[1] + (match[1] === '1' ? ' day' : ' days'));
            return;
        }
        match = key.match(/^(\d{1,2})月(\d{1,2})日$/);
        if (match) {
            const month = new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(2026, Number(match[1]) - 1, 1));
            node.nodeValue = raw.replace(key, month + ' ' + Number(match[2]));
            return;
        }
        if (!key || !translations[key]) return;
        const lead = raw.match(/^\s*/)[0], tail = raw.match(/\s*$/)[0];
        node.nodeValue = lead + translations[key] + tail;
    }
    function translateAttributes(element) {
        ['placeholder','title','aria-label'].forEach(attr => {
            if (!element.hasAttribute(attr)) return;
            const value = element.getAttribute(attr), key = clean(value);
            if (translations[key]) element.setAttribute(attr, translations[key]);
        });
    }
    function translateElement(root) {
        if (!root || root.nodeType !== 1 || root.closest(excluded)) return;
        translateAttributes(root);
        root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(translateAttributes);
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) translateTextNode(node);
    }
    function translate(root) {
        if (root.nodeType === Node.TEXT_NODE) translateTextNode(root);
        else translateElement(root);
        document.documentElement.lang = 'en';
    }

    translate(document.body);
    new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(translate)))
        .observe(document.body, { childList: true, subtree: true });
})();
