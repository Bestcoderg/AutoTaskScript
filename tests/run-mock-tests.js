/**
 * 用本地 mock 跑一遍龙湖 APP 签到脚本，验证脚本自己的行为（不碰线上）。
 *
 * 用法：node tests/run-mock-tests.js
 */

const path = require('path');
const { spawn } = require('child_process');
const mock = require('./longfor-mock');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'src', 'client', 'sudojia_longfor_app.js');
const BASE_URL = `http://127.0.0.1:${mock.PORT}`;

function runSignin({ token = 'test-token', captcha = 'cap-1', extraEnv = {} } = {}) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, [SCRIPT], {
            cwd: ROOT,
            env: {
                ...process.env,
                LONG_FOR_APP_TOKEN: token,
                LONG_FOR_APP_DX_CAPTCHA_TOKEN: captcha,
                LONG_FOR_APP_DX_RISK_TOKEN: 'test-risk-token',
                LONG_FOR_BASE_URL: BASE_URL,
                // 别让脚本真的去推送通知
                PUSH_KEY: '',
                ...extraEnv
            },
            windowsHide: true
        });
        let out = '';
        child.stdout.on('data', chunk => { out += chunk.toString('utf8'); });
        child.stderr.on('data', chunk => { out += chunk.toString('utf8'); });
        const timer = setTimeout(() => { try { child.kill(); } catch {} }, 60000);
        child.on('close', code => {
            clearTimeout(timer);
            resolve({ code, out });
        });
    });
}

async function setMode(mode) {
    await fetch(`http://127.0.0.1:${mock.PORT}/__mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
    });
}

async function resetState(keepCaptcha = false) {
    await fetch(`http://127.0.0.1:${mock.PORT}/__reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepCaptcha })
    });
}

async function getState() {
    const res = await fetch(`http://127.0.0.1:${mock.PORT}/__state`);
    return res.json();
}

const results = [];
function record(name, pass, note) {
    results.push({ name, pass, note });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${note || ''}`);
}

(async () => {
    await mock.start();
    try {
        // 1. 首次签到
        await resetState();
        let r = await runSignin({ captcha: 'cap-1' });
        let s = await getState();
        record('首次签到发放成长值',
            /签到成功！成长值\+5/.test(r.out) && s.granted === 1,
            `granted=${s.granted}`);

        // 2. 同一天重复签到（幂等）
        r = await runSignin({ captcha: 'cap-2' });
        s = await getState();
        record('同日重复签到不再发放',
            /今日已签到/.test(r.out) && s.granted === 1 && s.signedAccounts === 1,
            `granted=${s.granted} signed=${s.signedAccounts}`);

        // 3. 验证码被复用
        await resetState(true);
        await setMode('captcha-reuse');
        r = await runSignin({ captcha: 'cap-fixed' });
        const firstOk = /签到成功/.test(r.out);
        await resetState(true); // 账号状态清掉，但保留已用过的验证码
        await setMode('captcha-reuse'); // reset 会把模式重置成 ok，这里要再切回来
        r = await runSignin({ captcha: 'cap-fixed' });
        s = await getState();
        record('复用验证码会被拒（8040012）',
            firstOk && /8040012/.test(r.out) && s.granted === 0,
            `第一次=${firstOk ? '成功' : '失败'} 第二次=${/8040012/.test(r.out) ? '被拒' : '未拒'}`);

        // 4. 风控直接拒绝
        await resetState();
        await setMode('risk');
        r = await runSignin({ captcha: 'cap-risk' });
        s = await getState();
        record('风控拒绝时退出码为 0 并打日志',
            r.code === 0 && /8040012/.test(r.out) && s.granted === 0,
            `exit=${r.code}`);

        // 5. token 过期
        await resetState();
        await setMode('bad-token');
        r = await runSignin({ captcha: 'cap-bad' });
        record('token 过期能被识别',
            /Token校验失败/.test(r.out) && /10002|token已过期/.test(r.out),
            '');

        // 6. 服务端 500
        await resetState();
        await setMode('server-error');
        r = await runSignin({ captcha: 'cap-500' });
        record('服务端 500 时脚本不崩',
            r.code === 0 && /签到时发生异常|签到失败/.test(r.out),
            `exit=${r.code}`);

        // 7. 并发跑两次
        await resetState();
        const [a, b] = await Promise.all([
            runSignin({ captcha: 'cap-p1' }),
            runSignin({ captcha: 'cap-p2' })
        ]);
        s = await getState();
        const successCount = [a, b].filter(x => /签到成功！成长值/.test(x.out)).length;
        const alreadyCount = [a, b].filter(x => /今日已签到/.test(x.out)).length;
        record('并发两次只发一次成长值',
            s.granted === 1 && successCount === 1 && alreadyCount === 1,
            `granted=${s.granted} 成功=${successCount} 已签到=${alreadyCount}`);

        // 8. 请求头完整性
        await resetState();
        await runSignin({ captcha: 'cap-header' });
        s = await getState();
        const signReq = mock.state.requests.filter(item => item.path.endsWith('/signature/clock')).pop();
        record('签到请求带齐风控头',
            Boolean(signReq && signReq.hasRiskToken && signReq.captcha === 'cap-header' && signReq.userToken === 'test-token'),
            signReq ? `riskToken=${signReq.hasRiskToken} captcha=${signReq.captcha}` : '没有请求');
    } finally {
        await mock.stop();
        const failed = results.filter(item => !item.pass).length;
        console.log(`\n共 ${results.length} 项，失败 ${failed} 项`);
        process.exit(failed ? 1 : 0);
    }
})();
