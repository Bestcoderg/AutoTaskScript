/**
 * 龙湖签到接口的本地 mock —— 仅用于自测脚本逻辑，不连接任何线上服务。
 *
 * 复刻两个端点，并按需模拟各种失败：
 *   GET  /lmarketing-task-api-mvc-prod/openapi/task/v1/verify-token
 *   POST /lmarketing-task-api-mvc-prod/openapi/task/v1/signature/clock
 *
 * 控制用端点：
 *   GET  /__state              当前状态（模式、已签到账号数、已发成长值次数、请求数）
 *   POST /__reset              {keepCaptcha:true} 可保留"已用过的验证码"记录
 *   POST /__mode               {mode:"ok"|"risk"|"server-error"|"captcha-reuse"|"captcha-required"|"bad-token"}
 */

const http = require('http');

const PORT = Number(process.env.MOCK_PORT || 4399);
const BASE = '/lmarketing-task-api-mvc-prod/openapi/task/v1';

const state = {
    mode: 'ok',
    signed: new Set(),      // 当天已签到的账号
    usedCaptcha: new Set(), // 已消费过的验证码
    granted: 0,             // 实际发放成长值的次数
    requests: []
};

function reset(keepCaptcha) {
    state.mode = 'ok';
    state.signed.clear();
    if (!keepCaptcha) state.usedCaptcha.clear();
    state.granted = 0;
    state.requests = [];
}

function send(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
}

function header(req, name) {
    return req.headers[name.toLowerCase()] || '';
}

const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

        // ---- 控制端点 ----
        if (url.pathname === '/__state' && req.method === 'GET') {
            return send(res, 200, {
                mode: state.mode,
                signedAccounts: state.signed.size,
                granted: state.granted,
                usedCaptcha: state.usedCaptcha.size,
                requests: state.requests.length
            });
        }
        if (url.pathname === '/__reset' && req.method === 'POST') {
            let keepCaptcha = false;
            try { keepCaptcha = Boolean(JSON.parse(raw || '{}').keepCaptcha); } catch {}
            reset(keepCaptcha);
            return send(res, 200, { ok: true, keepCaptcha });
        }
        if (url.pathname === '/__mode' && req.method === 'POST') {
            try { state.mode = String(JSON.parse(raw || '{}').mode || 'ok'); } catch { state.mode = 'ok'; }
            return send(res, 200, { ok: true, mode: state.mode });
        }

        // ---- 业务端点 ----
        const userToken = header(req, 'x-lf-usertoken') || header(req, 'token');
        const captcha = header(req, 'x-lf-dxrisk-captcha-token');
        state.requests.push({
            at: new Date().toISOString(),
            path: url.pathname,
            userToken,
            captcha,
            hasRiskToken: Boolean(header(req, 'x-lf-dxrisk-token')),
            body: raw
        });

        if (url.pathname === `${BASE}/verify-token`) {
            if (state.mode === 'bad-token') return send(res, 200, { code: '10002', message: '用户token已过期' });
            if (!userToken) return send(res, 200, { code: '10002', message: '没有获取到用户token' });
            return send(res, 200, { code: '0000', message: '成功' });
        }

        if (url.pathname === `${BASE}/signature/clock`) {
            if (state.mode === 'server-error') {
                res.writeHead(500, { 'Content-Type': 'text/html' });
                return res.end('<h1>502 Bad Gateway</h1>');
            }
            if (state.mode === 'risk') return send(res, 200, { code: '8040012', message: '风控校验失败' });
            if (state.mode === 'captcha-required' && (!captcha || captcha === 'undefined')) {
                return send(res, 200, { code: '8040016', message: '缺少验证码 token' });
            }
            if (state.mode === 'captcha-reuse') {
                if (state.usedCaptcha.has(captcha)) return send(res, 200, { code: '8040012', message: '验证码已被使用' });
                state.usedCaptcha.add(captcha);
            }
            if (state.signed.has(userToken)) {
                return send(res, 200, { code: '0000', data: { is_popup: 0 } });
            }
            state.signed.add(userToken);
            state.granted += 1;
            return send(res, 200, {
                code: '0000',
                data: { is_popup: 1, reward_info: [{ reward_name: '成长值', reward_num: 5 }] }
            });
        }

        send(res, 404, { code: '404', message: 'not found' });
    });
});

function start() {
    return new Promise(resolve => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

function stop() {
    return new Promise(resolve => server.close(() => resolve()));
}

module.exports = { start, stop, state, reset, PORT };

if (require.main === module) {
    start().then(() => console.log(`mock listening on http://127.0.0.1:${PORT}`));
}
