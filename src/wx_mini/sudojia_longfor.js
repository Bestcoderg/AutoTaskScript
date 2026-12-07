/**
 * #小程序://龙湖天街/pi5MO0UC9oQJ49D
 *
 * 抓包 Host：https://gw2c-hw-open.longfor.com
 * 需要的请求头：
 *   - token / X-LF-UserToken ：用户 token（两处是同一个值）
 *   - User-Agent             ：必须是带 miniProgram/wx50282644351869da 后缀的微信 UA
 * export LONG_FOR_TOKEN = '<your token>'
 * 注意：官方小程序签到不发送 X-LF-DXRisk-Token；2026-12-07 起脚本默认也不发送。
 * 多账号用 & 或换行
 *
 * 2026-11-17 修复：对齐真实小程序请求头（补 token / X-LF-DXRisk-Token / Origin，
 * UA 加 miniProgram 后缀），用户信息改用 /supera/member/.../v2_6_0/v1/user-info。
 *
 * @author Telegram@sudojia
 * @site https://blog.imzjw.cn
 * @date 2024/09/18
 *
 * const $ = new Env('龙湖天街')
 * cron: 39 8 * * *
 */
const initScript = require('../utils/initScript')
const {$, notify, sudojia, checkUpdate} = initScript('龙湖天街');
const longForList = process.env.LONG_FOR_TOKEN ? process.env.LONG_FOR_TOKEN.split(/[\n&]/) : [];
// 消息推送
let message = '';
// 接口地址
// LONG_FOR_BASE_URL 仅用于本地 mock 自测，默认走线上
const baseUrl = process.env.LONG_FOR_BASE_URL || 'https://gw2c-hw-open.longfor.com'
// 真实小程序 UA（末尾 miniProgram/wx... 不能省，否则风控会拒签）
const DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.74(0x18004a30) NetType/4G Language/zh_CN miniProgram/wx50282644351869da';
// 请求头
const headers = {
    'User-Agent': process.env.LONG_FOR_UA || DEFAULT_UA,
    'Content-Type': 'application/json;charset=UTF-8',
    'Accept': 'application/json, text/plain, */*',
    'Origin': 'https://longzhu.longfor.com',
    'Referer': 'https://longzhu.longfor.com/',
    'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
};
// 签到抽奖的key
const API_KEY = 'c06753f1-3e68-437d-b592-b94656ea5517';
// supera 会员接口的 key
const SUPER_API_KEY = '98717e7a-a039-46af-8143-be7558a089c0';
const BU_CODE = 'C20400';
const DX_RISK_SOURCE = 5;
// 一次性验证码 token（由 longfor_captcha.js 现取，取不到则沿用旧行为）
const DX_RISK_CAPTCHA_TOKEN = process.env.LONG_FOR_DX_CAPTCHA_TOKEN || 'undefined';
// 官方小程序签到不发送 X-LF-DXRisk-Token。
// 2026-12-07：旧的设备 token 会被风控以 801810（活动太火爆）拒绝；
// 默认不发送，仅排障时可用 LONG_FOR_DX_RISK_TOKEN 显式覆盖。
const DX_RISK_TOKEN = process.env.LONG_FOR_DX_RISK_TOKEN || '';
const CHANNEL = 'C2';
// 签到活动ID
const ACTIVITY_NO_SIGN = '11111111111686241863606037740000';
// 抽奖活动ID
const ACTIVITY_NO_LOTTERY = '11111111111725156856102879310000';

!(async () => {
    await checkUpdate($.name, longForList);
    console.log(`\n当前 User-Agent\n\n${headers['User-Agent']}`);
    for (let i = 0; i < longForList.length; i++) {
        const index = i + 1;
        headers.token = longForList[i];
        console.log(`\n*****第[${index}]个${$.name}账号*****`);
        message += `📣====${$.name}账号[${index}]====📣\n`;
        await main();
        await $.wait(sudojia.getRandomWait(2e3, 3e3));
    }
    if (message) {
        await notify.sendNotify(`「${$.name}」`, `${message}`);
    }
})().catch((e) => $.logErr(e)).finally(() => $.done());

async function main() {
    await getUserInfo();
    await $.wait(sudojia.getRandomWait(1e3, 2e3));
    const signCode = await sign();
    if (signCode === '8040012' || signCode === '8040016') {
        message += '签到验证未通过，请在官方微信小程序里检查并完成签到。\n';
        return;
    }
    await $.wait(sudojia.getRandomWait(1e3, 2e3));
    await lotterySign();
    await $.wait(sudojia.getRandomWait(1e3, 2e3));
    await lottery();
}

/**
 * 获取用户信息（supera 会员接口，走 lmToken 头 + 独立 api key）
 *
 * @return {Promise<void>}
 */
async function getUserInfo() {
    try {
        const headerCp = {
            ...headers,
            'X-Gaia-Api-Key': SUPER_API_KEY,
            'X-LF-Bucode': BU_CODE,
            'X-LF-Channel': CHANNEL,
            'X-LF-Api-Version': 'v2_6_0',
            lmToken: headers.token,
        };
        delete headerCp.token;
        delete headerCp['X-LF-UserToken'];
        const data = await sudojia.sendRequest(`${baseUrl}/supera/member/api/bff/pages/v2_6_0/v1/user-info`, 'get', headerCp);
        if (!data || !data.data) {
            console.error(`获取用户信息失败 -> code: ${data?.code}, msg: ${data?.message || data?.msg || '响应无 data 字段'}`);
            return;
        }
        const phone = data.data.mobile || data.data.desensitizePhone || '';
        console.log(`${data.data.nickName}${phone ? `(${phone})` : ''}`);
        message += `${data.data.nickName}\n`;
    } catch (e) {
        console.error(`获取用户信息时发生异常:`, e.response?.data || e.message);
    }
}

/**
 * 每日签到
 *
 * @returns {Promise<string|undefined>} 签到失败时的业务码（如服务返回）
 */
async function sign() {
    try {
        const data = await sudojia.sendRequest(`${baseUrl}/lmarketing-task-api-mvc-prod/openapi/task/v1/signature/clock`, 'post', prepareHeaders(), {
            "activity_no": ACTIVITY_NO_SIGN
        });
        if (String(data?.code) !== '0000') {
            reportSignResult('rejected', data?.code);
            console.error(`签到失败 ->`, data);
            return data?.code == null ? undefined : String(data.code);
        }
        if (!data.data) {
            reportSignResult('error');
            return console.error('签到接口返回结果无法确认');
        }
        const newlySigned = data.data.is_popup === 1;
        const reward = data.data.reward_info?.[0]?.reward_num;
        reportSignResult(newlySigned ? 'signed' : 'already-signed', newlySigned ? reward : undefined);
        const label = newlySigned ? `签到成功！${reward == null ? '' : `成长值+${reward}`}` : '今日已签到';
        console.log(label);
        message += `${label}\n`;
    } catch (e) {
        const code = e.response?.data?.code;
        reportSignResult(code ? 'rejected' : 'error', code);
        console.error(`签到时发生异常:`, e.response?.data || e.message);
        return code == null ? undefined : String(code);
    }
}

// Keep the sign-in outcome separate from member and lottery output.
function reportSignResult(status, value) {
    const numericValue = /^\d{1,12}$/.test(String(value)) ? ` ${value}` : '';
    console.log(`[MINI-SIGN] ${status}${numericValue}`);
}

/**
 * 签到抽奖
 *
 * @returns {Promise<void>}
 */
async function lotterySign() {
    try {
        const data = await sudojia.sendRequest(`${baseUrl}/lmarketing-task-api-mvc-prod/openapi/task/v1/lottery/sign`, 'post', prepareHeaders(), {
            "activity_no": ACTIVITY_NO_LOTTERY,
            "task_id": ""
        });
        if ('802010' === data.code) {
            return console.log(`抽奖活动已结束，跳过`);
        }
        if ('0000' !== data.code) {
            return console.error(`抽奖签到失败 ->`, data);
        }
        console.log(`抽奖签到成功，获得${data.data.ticket_times}次抽奖机会`);
        message += `抽奖签到成功\n`
    } catch (e) {
        console.error(`抽奖签到时发生异常:`, e.response?.data || e.message);
    }
}

/**
 * 抽奖
 *
 * @returns {Promise<void>}
 */
async function lottery() {
    try {
        const data = await sudojia.sendRequest(`${baseUrl}/lmarketing-task-api-mvc-prod/openapi/task/v1/lottery/luck`, 'post', prepareHeaders(), {
            "activity_no": ACTIVITY_NO_LOTTERY,
            "task_id": ""
        });
        if ('802010' === data.code) {
            return console.log(`抽奖活动已结束，跳过`);
        }
        if ('0000' !== data.code) {
            return console.error(`抽奖失败`, data);
        }
        console.log(`抽奖成功，获得${data.data.desc}`);
        message += `抽奖成功，获得${data.data.desc}\n\n`;
    } catch (e) {
        console.error(`抽奖时发生异常:`, e.response?.data || e.message);
    }
}

function prepareHeaders() {
    const headerCp = {...headers};
    headerCp['X-GAIA-API-KEY'] = API_KEY;
    headerCp['token'] = headers.token;
    headerCp['X-LF-UserToken'] = headers.token;
    headerCp['X-LF-Bu-Code'] = BU_CODE;
    headerCp['X-LF-DXRisk-Source'] = DX_RISK_SOURCE;
    headerCp['X-LF-DXRisk-Captcha-Token'] = DX_RISK_CAPTCHA_TOKEN;
    if (DX_RISK_TOKEN) headerCp['X-LF-DXRisk-Token'] = DX_RISK_TOKEN;
    headerCp['X-LF-Channel'] = CHANNEL;
    return headerCp;
}
