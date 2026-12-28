/**
 * QQ 联系人过滤工具：识别并过滤腾讯内置数据线/系统虚拟设备条目（如「我的电脑」「我的手机」「我的Pad」），
 * 防止其作为普通私聊好友进入联系人缓存、记忆档案列表，以及防止用内部虚拟 ID 撞号拉取陌生人头像。
 */
const SYSTEM_VIRTUAL_NAMES = new Set([
    '我的电脑',
    '我的手机',
    '我的pad',
    '我的ipad',
    '我的iphone',
    '我的mac',
    '我的平板',
    '我的手表',
    '我的android手机',
    '我的安卓手机',
    '文件传输助手',
    'qq团队',
    'qq安全中心',
    'qq邮箱提醒',
    'qq空间',
    'qzone',
    '腾讯新闻',
    '系统消息',
    '设备锁',
]);
const SYSTEM_VIRTUAL_UIDS = new Set([
    '10000',
    '10001',
    '66600000',
    '2854196310',
    '80000000',
    // SnowLuma DataLine 虚拟设备 UIN (0x7E000001~0x7E000003: 我的电脑/我的手机/我的Pad)
    '2113929217',
    '2113929218',
    '2113929219',
]);
export function isVirtualSystemUid(uid) {
    const s = String(uid ?? '').trim();
    return Boolean(s && SYSTEM_VIRTUAL_UIDS.has(s));
}
function normalizeContactLabel(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase();
}
/**
 * 判断联系人条目是否为 QQ 内置虚拟设备或系统账号。
 * 仅在明确命中协议层设备标志、已知系统伪 UIN、或未设置真实自定义备注的内置设备名称时返回 true，避免误伤真实好友。
 * @param {object|null|undefined} friend
 * @returns {boolean}
 */
export function isVirtualSystemFriend(friend) {
    if (!friend || typeof friend !== 'object')
        return false;
    if (friend.is_device === true || friend.isDevice === true)
        return true;
    const rawCategoryId = friend.categoryId ?? friend.category_id;
    if (rawCategoryId !== undefined &&
        rawCategoryId !== null &&
        String(rawCategoryId).trim() !== '' &&
        Number(rawCategoryId) === -1) {
        return true;
    }
    const uid = String(friend.user_id ?? friend.userId ?? '').trim();
    if (isVirtualSystemUid(uid))
        return true;
    const nick = normalizeContactLabel(friend.nickname ?? friend.qqNickname ?? '');
    const remark = normalizeContactLabel(friend.remark ?? '');
    if (nick && SYSTEM_VIRTUAL_NAMES.has(nick)) {
        if (!remark || remark === nick || SYSTEM_VIRTUAL_NAMES.has(remark))
            return true;
    }
    if (!nick && remark && SYSTEM_VIRTUAL_NAMES.has(remark)) {
        return true;
    }
    return false;
}
/**
 * 过滤掉内置虚拟设备与系统账号，仅保留真实 QQ 好友条目。
 * @param {Array<object>} friends
 * @returns {Array<object>}
 */
export function filterRealFriends(friends) {
    if (!Array.isArray(friends))
        return [];
    return friends.filter((friend) => friend && !isVirtualSystemFriend(friend));
}
