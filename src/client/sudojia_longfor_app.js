/**
 * #龙湖APP 签到
 *
 * 抓包 Host：https://gw2c-hw-open.longfor.com
 * APP 签到页为 H5（Origin: https://longzhu.longfor.com），抓 X-LF-UserToken 的值
 * export LONG_FOR_APP_TOKEN = '67ef1626xxxxxxxxxxxxxxxxx'
 * 多账号用 & 或换行
 *
 * 与小程序签到（sudojia_longfor.js）相互独立，activity_no 不同，每日可各签一次。
 *
 * 注意：X-LF-DXRisk-Token 为 APP 反作弊 SDK 生成，可能随时间失效，
 *       失效后签到被拒（code 8040012 等），需重新抓包更新本文件 DX_RISK_TOKEN。
 *
 * @date 2026/06/30
 */

const initScript = require('../utils/initScript')
const {$, notify, sudojia, checkUpdate} = initScript('龙湖APP');
const longForAppList = process.env.LONG_FOR_APP_TOKEN ? process.env.LONG_FOR_APP_TOKEN.split(/[\n&]/) : [];
// 消息推送
let message = '';
// 接口地址
// LONG_FOR_BASE_URL 仅用于本地 mock 自测，默认走线上
const baseUrl = process.env.LONG_FOR_BASE_URL || 'https://gw2c-hw-open.longfor.com'
// 请求头（APP 签到 H5 页固定 UA，勿用随机微信 UA）
const headers = {
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 &MAIAWebKit_iOS_com.longfor.supera_1.25.2_202605141808_Default_3.3.1.0',
    'Content-Type': 'application/json;charset=UTF-8',
    'Accept': 'application/json, text/plain, */*',
    'Origin': 'https://longzhu.longfor.com',
    'Referer': 'https://longzhu.longfor.com/',
    'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
};
// 签到抽奖的 key（与小程序相同）
const API_KEY = 'c06753f1-3e68-437d-b592-b94656ea5517';
const BU_CODE = 'L00602';
const DX_RISK_SOURCE = 2;
const DX_RISK_CAPTCHA_TOKEN = process.env.LONG_FOR_APP_DX_CAPTCHA_TOKEN || 'undefined';
// APP 反作弊令牌（动态生成，失效需重抓；真实值由 run-longfor-app.ps1 注入，勿提交）
const DX_RISK_TOKEN = process.env.LONG_FOR_APP_DX_RISK_TOKEN || '';
const CHANNEL = 'L0';
// APP 签到活动ID（与小程序不同）
const ACTIVITY_NO_SIGN = '11111111111736501868255956070000';

!(async () => {
    await checkUpdate($.name, longForAppList);
    console.log(`\n已固定 APP User-Agent\n\n${headers['User-Agent']}`);
    for (let i = 0; i < longForAppList.length; i++) {
        const index = i + 1;
        headers.lmToken = longForAppList[i];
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
    await verifyToken();
    await $.wait(sudojia.getRandomWait(1e3, 2e3));
    await sign();
}

/**
 * 校验 Token 是否有效
 *
 * @return {Promise<void>}
 */
async function verifyToken() {
    try {
        const headerCp = prepareHeaders();
        const data = await sudojia.sendRequest(`${baseUrl}/lmarketing-task-api-mvc-prod/openapi/task/v1/verify-token`, 'get', headerCp);
        if ('0000' !== data.code) {
            console.error(`Token校验失败 -> code: ${data.code}, msg: ${data.message || ''}`);
            message += `Token校验失败\n`;
            return;
        }
        console.log(`Token有效`);
        message += `Token有效\n`;
    } catch (e) {
        console.error(`Token校验时发生异常:`, e.response?.data || e.message);
    }
}

/**
 * 每日签到
 *
 * @returns {Promise<void>}
 */
async function sign() {
    try {
        const data = await sudojia.sendRequest(`${baseUrl}/lmarketing-task-api-mvc-prod/openapi/task/v1/signature/clock`, 'post', prepareHeaders(), {
            "activity_no": ACTIVITY_NO_SIGN
        });
        if ('0000' !== data.code) {
            console.error(`签到失败 ->`, data);
            if (data.code === '8040012') {
                console.error(`提示：8040012 通常表示 DXRisk 验证码 token 失效，请重新抓取 X-LF-DXRisk-Captcha-Token，并更新 run-longfor-app.ps1 的 LONG_FOR_APP_DX_CAPTCHA_TOKEN`);
            }
            return;
        }
        data.data.is_popup === 1 ? console.log(`签到成功！成长值+${data.data.reward_info[0].reward_num}`) : console.log(`今日已签到`);
        data.data.is_popup === 1 ? message += `签到成功！成长值+${data.data.reward_info[0].reward_num}\n` : message += `今日已签到\n`;
    } catch (e) {
        console.error(`签到时发生异常:`, e.response?.data || e.message);
    }
}

function prepareHeaders() {
    const headerCp = JSON.parse(JSON.stringify(headers));
    headerCp['X-Gaia-Api-Key'] = API_KEY;
    headerCp['X-LF-UserToken'] = headers.lmToken;
    headerCp['X-LF-Bu-Code'] = BU_CODE;
    headerCp['X-LF-DXRisk-Source'] = DX_RISK_SOURCE;
    headerCp['X-LF-DXRisk-Captcha-Token'] = DX_RISK_CAPTCHA_TOKEN;
    headerCp['X-LF-DXRisk-Token'] = DX_RISK_TOKEN;
    headerCp['X-LF-Channel'] = CHANNEL;
    headerCp['token'] = headers.lmToken;
    return headerCp;
}
