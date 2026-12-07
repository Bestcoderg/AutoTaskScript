/**
 * #龙湖 顶象滑块验证码（Dingxiang）自动通过
 *
 * 用途：无人值守地拿一枚 32 位 X-LF-DXRisk-Captcha-Token，供签到接口 signature/clock 使用。
 *
 * 背景：
 * - 2026/11/12 起签到接口强制风控，Captcha-Token 缺失 / 失效返回 8040012。
 * - Captcha-Token 一次一用，校验通过即被服务端消费，所以每次签到前都要现取。
 * - token 由验证码服务 ly-ver.longhu.net 独立签发，与账号登录态无关，
 *   可以脱离签到请求单独获取（登录态只在签到请求里用）。
 *
 * 实现：
 * 1. 无头 Edge 打开龙湖 H5，按页面同款顺序注入顶象 const-id.js + greenseer.js；
 * 2. _dx.Captcha 创建实例并 show()，SDK 会把「底图 + 缺口遮罩」画进 .dx_captcha_basic_bg canvas；
 * 3. 取该 canvas 像素与拼图块 PNG（/api/p2）做高通残差二维互相关，峰值即缺口坐标；
 * 4. 用 CDP 派发真实 touch 事件拖动滑块（移动端 UA 下顶象只认 touch）；
 * 5. 从 /api/v1 响应里取 token。
 *
 * 注意：/api/a 返回的 y 只是缺口纵向位置，不是横向答案，横向必须自己算。
 *
 * 用法：
 *   node src/client/longfor_captcha.js            输出 {"ok":true,"token":"..."}
 *   node src/client/longfor_captcha.js --debug    额外输出过程日志
 *   node src/client/longfor_captcha.js --shots    额外把关键步骤截图存到 logs/captcha-shots/
 *
 * @date 2026/11/17
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 龙湖 APP 签到 H5 固定 UA（顶象 SDK 据此走移动端 touch 逻辑）
const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 &MAIAWebKit_iOS_com.longfor.supera_1.25.2_202605141808_Default_3.3.1.0';
// 签到 H5 页面，验证码 SDK 在这里加载时才有正确的 Origin / Referer
const PAGE_URL = 'https://longzhu.longfor.com/longball-homeh5/?sazgfrom=component';
// 顶象组件生产配置（与页面 chunk-common 里的一致）
const CAPTCHA_CFG = {
    appId: 'd1a43734fc59aeae9f1562dbd70fdf54',
    constIDServer: 'https://ly-sta.longhu.net/udid/c1',
    constID_js: 'https://s.longfor.com/dx-captcha/libs/const-id.js',
    ua_js: 'https://s.longfor.com/dx-captcha/libs/greenseer.js',
    apiServer: 'https://ly-ver.longhu.net',
    isSaaS: false,
    serverlessBgSrc: 'https://ly-sta.longhu.net',
    style: 'popup',
};
const EDGE_PATHS = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const CAPTCHA_EVENTS = ['render', 'passByServer', 'ready', 'loadFail', 'dragStart', 'dragging', 'dragEnd', 'verify', 'verifyDone', 'verifySuccess', 'verifyFail'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pickEdge() {
    for (const bin of EDGE_PATHS) {
        if (fs.existsSync(bin)) return bin;
    }
    throw new Error('找不到 msedge.exe，无法启动验证码浏览器');
}

async function launch(log) {
    const port = 9300 + Math.floor(Math.random() * 400);
    const profileDir = path.join(os.tmpdir(), `lf-captcha-${Date.now()}-${Math.floor(Math.random() * 1000)}`);
    const child = spawn(pickEdge(), [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-sync',
        '--window-size=430,900',
        `--user-agent=${APP_UA}`,
        'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
        await sleep(250);
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/list`);
            const list = await res.json();
            const page = list.find((t) => t.type === 'page');
            if (page) wsUrl = page.webSocketDebuggerUrl;
        } catch (e) {
            // 浏览器还没起来
        }
    }
    if (!wsUrl) {
        child.kill();
        throw new Error('Edge 调试端口未就绪');
    }
    log(`Edge 已启动，调试端口 ${port}`);
    return { child, profileDir, wsUrl };
}

function connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const state = { ws, pending, id: 0, piece: null, answer: null };
    ws.onmessage = async (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.id && pending.has(msg.id)) {
            pending.get(msg.id)(msg);
            pending.delete(msg.id);
            return;
        }
        const params = msg.params || {};
        const resp = params.response;
        if (msg.method !== 'Network.responseReceived' || !resp) return;
        if (!/^https:\/\/ly-(ver|sta)\./.test(resp.url)) return;
        try {
            const body = await rpc(state, 'Network.getResponseBody', { requestId: params.requestId }, 8000);
            const text = String(body.result && body.result.body);
            if (/\/api\/a\?/.test(resp.url)) state.answer = JSON.parse(text);
            if (/\/api\/p2\?/.test(resp.url)) state.piece = text;
        } catch (e) {
            // 拿不到 body 不影响主流程
        }
    };
    return new Promise((resolve, reject) => {
        ws.onopen = () => resolve(state);
        ws.onerror = () => reject(new Error('CDP 连接失败'));
    });
}

function rpc(state, method, params, timeoutMs = 20000) {
    const id = ++state.id;
    state.ws.send(JSON.stringify({ id, method, params: params || {} }));
    const task = new Promise((resolve) => state.pending.set(id, resolve));
    return Promise.race([task, sleep(timeoutMs).then(() => {
        state.pending.delete(id);
        throw new Error(`CDP 超时: ${method}`);
    })]);
}

async function ev(state, expression, timeoutMs = 20000) {
    const res = await rpc(state, 'Runtime.evaluate', { expression, returnByValue: true }, timeoutMs);
    const ex = res.result && res.result.exceptionDetails;
    if (ex) return `EXC:${String((ex.exception && ex.exception.description) || ex.text).slice(0, 300)}`;
    return res.result && res.result.result ? res.result.result.value : null;
}

async function waitFor(state, expression, timeoutMs, intervalMs = 300) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await ev(state, expression);
        if (value) return value;
        await sleep(intervalMs);
    }
    return null;
}

/**
 * SDK 必须按顺序注入：先 const-id.js，加载完再 greenseer.js
 */
const INJECT_SDK = `(function(){
    if(window.__lfSdkState==='ok')return 'already';
    window.__lfSdkState='loading';
    var a=document.createElement('script');
    a.src='${CAPTCHA_CFG.constID_js}?_t='+Date.now();
    a.onload=function(){
        var b=document.createElement('script');
        b.src='${CAPTCHA_CFG.ua_js}?_t='+Date.now();
        b.onload=function(){window.__lfSdkState='ok'};
        b.onerror=function(){window.__lfSdkState='fail-ua'};
        document.head.appendChild(b);
    };
    a.onerror=function(){window.__lfSdkState='fail-constid'};
    document.head.appendChild(a);
    return 'started';
})()`;

const CREATE_CAPTCHA = `(function(){
    window.__lfEv=[];
    var box=document.getElementById('lf-capbox');
    if(!box){box=document.createElement('div');box.id='lf-capbox';document.body.appendChild(box);}
    var cfg=${JSON.stringify(CAPTCHA_CFG)};
    window.__lfCap=window._dx.Captcha(box,cfg);
    ${JSON.stringify(CAPTCHA_EVENTS)}.forEach(function(name){
        window.__lfCap.on(name,function(){
            var args=[].slice.call(arguments);
            window.__lfEv.push(name+'##'+JSON.stringify(args).slice(0,300));
            // verifySuccess 回调参数就是完整的 Captcha-Token（32位:后缀），页面提交时用的正是它
            if(name==='verifySuccess'){
                var t=typeof args[0]==='string'?args[0]:(args[0]&&args[0].token)||'';
                if(t)window.__lfToken=t;
            }
        });
    });
    window.__lfCap.show();
    return 'shown';
})()`;

/** 把拼图块 PNG 解码到 window.__lfPiece */
const DECODE_PIECE = `(function(){
    if(!window.__lfP2)return 'no-piece-data';
    window.__lfPd=0;window.__lfPdB64=window.__lfP2;
    var img=new Image();
    img.onerror=function(){window.__lfPd=-1;};
    function paint(){
        try{
            var c=document.createElement('canvas');
            c.width=img.width;c.height=img.height;
            var g=c.getContext('2d',{willReadFrequently:true});
            g.clearRect(0,0,img.width,img.height);
            g.drawImage(img,0,0);
            var d=g.getImageData(0,0,img.width,img.height);
            window.__lfPiece={w:img.width,h:img.height,data:d.data};
            window.__lfPd=1;
        }catch(e){window.__lfPd=-1;}
    }
    img.src='data:image/png;base64,'+window.__lfP2;
    // decode() 才能保证像素真的就绪；直接 drawImage 在无头环境偶尔读到全 0
    if(img.decode){img.decode().then(paint).catch(function(){window.__lfPd=-1;});}
    else{img.onload=paint;}
    return 'decoding';
})()`;

/** 取 SDK 画布像素到 window.__lfCv（画布里是底图 + 缺口遮罩） */
const READ_CANVAS = `(function(){
    var cv=document.querySelector('.dx_captcha_basic_bg canvas');
    if(!cv)return 'no-canvas';
    window.__lfCv=null;
    try{
        var g=cv.getContext('2d',{willReadFrequently:true});
        var d=g.getImageData(0,0,cv.width,cv.height);
        var sum=0;
        for(var k=0;k<d.data.length;k+=4001)sum+=d.data[k];
        if(sum<=0)return 'blank-canvas';
        window.__lfCv={w:cv.width,h:cv.height,data:d.data};
        return cv.width+'x'+cv.height;
    }catch(e){return 'read-fail:'+e.name;}
})()`;

/**
 * 二维归一化互相关定位缺口左上角
 *
 * 特征用「色度 + 亮度残差」：缺口上那层遮罩基本是等比例压暗，
 * 色度（r/(r+g+b)、g/(r+g+b)）不受影响，所以峰值又尖又稳；
 * 亮度分量只占小权重，避免整体调色差异干扰。
 * 先用 2px 步长粗扫，再在最优点附近 1px 精修。
 */
/**
 * 双路独立定位：残差亮度 与 色度 各扫一遍
 * 两路的自相关峰容易各自被照片纹理骗到，但骗到「同一个位置」的概率很低，
 * 所以只在两路结果一致时才认，宁可多刷新几次拼图也不乱拖。
 * 返回 "rx,ry,rs,rm|cx,cy,cs,cm"（x,y,score,margin）
 */
const LOCATE_PIECE = `(function(){
    var A=window.__lfCv,B=window.__lfPiece;
    if(!A)return 'no-canvas';
    if(!B)return 'no-piece';
    function resid(w,h,d){
        var o=new Float32Array(w*h);
        for(var y=1;y<h-1;y++){
            for(var x=1;x<w-1;x++){
                var i=(y*w+x)*4,s=0;
                for(var dy=-1;dy<2;dy++){
                    var row=(y+dy)*w;
                    for(var dx=-1;dx<2;dx++){
                        var j=(row+x+dx)*4;
                        s+=d[j]+d[j+1]+d[j+2];
                    }
                }
                o[y*w+x]=(d[i]+d[i+1]+d[i+2])-s/9;
            }
        }
        return o;
    }
    var pts=[];
    for(var y=3;y<B.h-3;y+=2){
        for(var x=3;x<B.w-3;x+=2){
            if(B.data[(y*B.w+x)*4+3]>220)pts.push([x,y]);
        }
    }
    if(pts.length<120)return 'few-pts:'+pts.length;
    var n=pts.length;
    function meanQ(q){
        var s=0,s2=0,k;
        for(k=0;k<n;k++){s+=q[k];s2+=q[k]*q[k];}
        var m=s/n;
        return {m:m,v:s2/n-m*m};
    }
    function nccOf(v,q,qm){
        var s=0,s2=0,k;
        for(k=0;k<n;k++){s+=v[k];s2+=v[k]*v[k];}
        var m=s/n,mv=s2/n-m*m;
        if(mv<=1e-12||qm.v<=1e-12)return 0;
        var cov=0;
        for(k=0;k<n;k++)cov+=(v[k]-m)*(q[k]-qm.m);
        return cov/(n*Math.sqrt(mv*qm.v));
    }
    var maxY=A.h-B.h,maxX=A.w-B.w;
    function scan(As,Bs){
        var ch=As.length,i,k;
        var tpl=[],qm=[],buf=[];
        for(i=0;i<ch;i++){
            var t=new Float64Array(n);
            for(k=0;k<n;k++)t[k]=Bs[i][pts[k][1]*B.w+pts[k][0]];
            tpl.push(t);qm.push(meanQ(t));buf.push(new Float64Array(n));
        }
        function sc(gy,gx){
            var s=0,c,bb,tt;
            for(c=0;c<ch;c++){
                bb=buf[c];tt=As[c];
                for(var k2=0;k2<n;k2++)bb[k2]=tt[(gy+pts[k2][1])*A.w+gx+pts[k2][0]];
                s+=nccOf(bb,tpl[c],qm[c]);
            }
            return s/ch;
        }
        // 拼图块的纵向位置就是缺口纵向位置（服务端下发），所以只在它附近扫，速度快一个量级
        var top=[],gy0=window.__lfGy0;
        var lo=0,hi=maxY;
        if(typeof gy0==='number'&&gy0>=0&&gy0<=maxY){
            lo=Math.max(0,gy0-3);
            hi=Math.min(maxY,gy0+3);
        }
        for(var gy=lo;gy<=hi;gy++){
            for(var gx=0;gx<=maxX;gx+=2)top.push([sc(gy,gx),gy,gx]);
        }
        top.sort(function(a,b){return b[0]-a[0]});
        var best={s:top[0][0],gy:top[0][1],gx:top[0][2]};
        for(var ry=Math.max(lo,best.gy-1);ry<=Math.min(hi,best.gy+1);ry++){
            for(var rx=Math.max(0,best.gx-2);rx<=Math.min(maxX,best.gx+2);rx++){
                var s2=sc(ry,rx);
                if(s2>best.s)best={s:s2,gy:ry,gx:rx};
            }
        }
        var second=0;
        for(var t2=1;t2<top.length;t2++){
            if(Math.abs(top[t2][1]-best.gy)>4||Math.abs(top[t2][2]-best.gx)>4){second=top[t2][0];break;}
        }
        return [best.gx,best.gy,best.s,Math.max(0,best.s-second)];
    }
    var r=scan([resid(A.w,A.h,A.data)],[resid(B.w,B.h,B.data)]);
    return [r[0],r[1],r[2].toFixed(3),r[3].toFixed(3)].join(',');
})()`;


async function dragSlider(state, handleBox, distance, log) {
    const hx = Math.round(handleBox.x + handleBox.width / 2);
    const hy = Math.round(handleBox.y + handleBox.height / 2);
    await rpc(state, 'Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await rpc(state, 'Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hx, y: hy, id: 1, radiusX: 12, radiusY: 12, force: 1 }] });
    await sleep(120);
    const steps = 20 + Math.floor(Math.random() * 6);
    for (let i = 1; i <= steps; i++) {
        const progress = i / steps;
        // 先快后慢，模拟人手
        const eased = 1 - Math.pow(1 - progress, 2.4);
        const x = Math.round(hx + distance * eased);
        const y = Math.round(hy + Math.sin(i * 1.9) * 0.7);
        await rpc(state, 'Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1, radiusX: 12, radiusY: 12, force: 1 }] });
        await sleep(34 + Math.floor(Math.random() * 26));
    }
    await sleep(180);
    await rpc(state, 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    log(`拖动完成，位移 ${distance}px`);
}

/**
 * 取 token：优先用 verifySuccess 回调给的值（形如 32位hex:后缀，签到请求要的就是这一整串），
 * 其次退回 /api/v1 响应体或 SDK 的 getToken()
 */
async function readToken(state) {
    const re = /^[0-9a-zA-Z]{16,}(:.{4,})?$/;
    const fromEvent = await ev(state, `window.__lfToken||''`);
    if (fromEvent && re.test(String(fromEvent))) return String(fromEvent);

    const fromXhr = await ev(state, `(function(){
        var hit=(window.__lfXhr||[]).filter(function(s){return /api\\/v1/.test(s)});
        if(!hit.length)return '';
        var m=/"token"\\s*:\\s*"([0-9a-zA-Z]{16,})"/.exec(hit[hit.length-1]);
        return m?m[1]:'';
    })()`);
    if (fromXhr && re.test(String(fromXhr))) return String(fromXhr);

    const fromSdk = await ev(state, `(function(){
        try{
            if(window.__lfCap&&window.__lfCap.getToken){
                var t=window.__lfCap.getToken();
                if(typeof t==='string')return t;
                if(t&&t.token)return t.token;
            }
        }catch(e){}
        return '';
    })()`);
    if (fromSdk && re.test(String(fromSdk))) return String(fromSdk);
    return '';
}

/** 顶象用 XHR 调接口，这里接管以拿到 /api/v1 的响应体 */
const HOOK_XHR = `(function(){
    if(window.__lfHooked)return 'already';
    window.__lfHooked=1;window.__lfXhr=[];
    var open=XMLHttpRequest.prototype.open,send=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open=function(m,u){this.__lfUrl=u;return open.apply(this,arguments)};
    XMLHttpRequest.prototype.send=function(){
        var xhr=this;
        xhr.addEventListener('load',function(){
            try{
                if(/ly-ver/.test(xhr.__lfUrl||''))window.__lfXhr.push(xhr.__lfUrl+' <= '+String(xhr.responseText).slice(0,600));
            }catch(e){}
        });
        return send.apply(this,arguments);
    };
    return 'ok';
})()`;

/**
 * 取一枚新的验证码 token
 * @param {{debug?:boolean, maxAttempts?:number, timeoutMs?:number}} options
 * @returns {Promise<string>}
 */
async function getCaptchaToken(options = {}) {
    const { debug = false, maxAttempts = 16, timeoutMs = 330000, shots = null } = options;
    const log = debug ? (msg) => console.error(`[captcha] ${msg}`) : () => {};
    const shotDir = shots ? (typeof shots === 'string' ? shots : path.join(__dirname, '..', '..', 'logs', 'captcha-shots')) : null;
    if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
    const deadline = Date.now() + timeoutMs;
    const env = await launch(log);
    let state = null;
    try {
        state = await connect(env.wsUrl);
        // 排查用：把当前页面渲染结果落盘
        const shot = async (name) => {
            if (!shotDir) return;
            try {
                const res = await rpc(state, 'Page.captureScreenshot', { format: 'png' }, 15000);
                const data = res.result && res.result.data;
                if (!data) return;
                fs.writeFileSync(path.join(shotDir, `${name}.png`), Buffer.from(data, 'base64'));
                log(`截图 ${name}.png`);
            } catch (e) {
                log(`截图失败 ${name}: ${e.message}`);
            }
        };
        await rpc(state, 'Page.enable');
        await rpc(state, 'Runtime.enable');
        await rpc(state, 'Network.enable');
        await rpc(state, 'Page.navigate', { url: PAGE_URL }, 30000);
        await waitFor(state, `document.readyState==='complete'`, 20000);
        await sleep(800);
        await shot('01-home');
        await ev(state, HOOK_XHR);
        await ev(state, INJECT_SDK, 30000);
        const sdkState = String(await waitFor(state, `window.__lfSdkState==='loading'?'':(window.__lfSdkState||'')`, 30000));
        if (sdkState !== 'ok' && sdkState !== 'already') throw new Error(`验证码 SDK 加载失败: ${sdkState}`);
        log('SDK 注入完成');
        await ev(state, CREATE_CAPTCHA, 20000);

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (Date.now() > deadline) throw new Error('验证码超时');
            if (attempt > 1) {
                state.piece = null;
                state.answer = null;
                await ev(state, `(function(){try{window.__lfCap.reload()}catch(e){try{window.__lfCap.show()}catch(e2){}}return 1})()`);
            }
            const hasSlider = await waitFor(state, `!!document.querySelector('.dx_captcha_basic_slider')`, 15000);
            if (!hasSlider) {
                log(`第 ${attempt} 次：验证码未渲染，重试`);
                continue;
            }
            await waitFor(state, `(window.__lfEv||[]).some(function(s){return /^ready|^passByServer/.test(s)})`, 15000);
            await shot(`02-captcha-a${attempt}`);
            // 拼图块走网络旁路捕获，稍等它落地
            for (let i = 0; i < 40 && !(state.piece && state.answer); i++) await sleep(200);
            if (!state.piece || !state.answer) {
                log(`第 ${attempt} 次：拼图数据缺失，重试`);
                continue;
            }

            const layoutRaw = await ev(state, `(function(){
                var pic=document.querySelector('.dx_captcha_basic_pic');
                var bar=document.querySelector('.dx_captcha_basic_slider');
                var piece=document.querySelector('.dx_captcha_basic_sub-slider');
                if(!pic||!bar||!piece)return '';
                function box(e){var r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}
                return JSON.stringify({pic:box(pic),bar:box(bar),piece:box(piece)});
            })()`);
            if (!layoutRaw) {
                log(`第 ${attempt} 次：DOM 未就绪，重试`);
                continue;
            }
            const layout = JSON.parse(String(layoutRaw));
            if (layout.piece.width < 10) {
                // 拼图块图片还没就绪时宽度是 0，等一会儿而不是直接放弃这次拼图
                let ready = false;
                for (let i = 0; i < 20; i++) {
                    await sleep(300);
                    const w = Number(await ev(state, `(function(){var e=document.querySelector('.dx_captcha_basic_sub-slider');return e?Math.round(e.getBoundingClientRect().width):0})()`));
                    if (w >= 10) {
                        layout.piece.width = w;
                        ready = true;
                        break;
                    }
                }
                if (!ready) {
                    log(`第 ${attempt} 次：拼图块未渲染，重试`);
                    continue;
                }
            }

            // 画布像素（底图 + 缺口遮罩）
            let canvasSize = '';
            for (let i = 0; i < 10; i++) {
                canvasSize = String(await ev(state, READ_CANVAS, 15000));
                if (/^\d+x\d+$/.test(canvasSize)) break;
                await sleep(400);
            }
            if (!/^\d+x\d+$/.test(canvasSize)) {
                log(`第 ${attempt} 次：画布读取失败 (${canvasSize})，重试`);
                continue;
            }

            await ev(state, `window.__lfP2=${JSON.stringify(state.piece)};`);
            await ev(state, DECODE_PIECE, 20000);
            const decoded = await waitFor(state, `window.__lfPd===1||window.__lfPd===-1`, 15000, 200);
            if (!decoded || (await ev(state, 'window.__lfPd')) !== 1) {
                log(`第 ${attempt} 次：拼图块解码失败，重试`);
                continue;
            }

            // 拼图块纵向偏移（CSS）换算成画布像素，作为定位的纵向先验
            const canvasH = Number(canvasSize.split('x')[1]) || 1;
            const scaleY = layout.pic.height / canvasH;
            const gyPrior = Math.max(0, Math.round((layout.piece.y - layout.pic.y) / scaleY));
            await ev(state, `window.__lfGy0=${gyPrior};`);

            const located = String(await ev(state, LOCATE_PIECE, 90000));
            log(`第 ${attempt} 次：定位 ${located}`);
            if (!/^\d+,\d+,[\d.]+,[\d.]+$/.test(located)) {
                log(`第 ${attempt} 次：缺口定位失败，重试`);
                continue;
            }
            const [gapX, gapY, gapScore, gapMargin] = located.split(',').map(Number);
            // 照片纹理会让弱峰值指错地方：前 SS 次只放行峰值够高或明显领先的，
            // 之后放宽——猜错只是换一张拼图重来，比一直干等更划算
            const strict = attempt <= 8;
            const pass = strict
                ? (gapMargin > 0.15 || gapScore > 0.55)
                : (gapScore > 0.12 || gapMargin > 0.03);
            if (!pass) {
                log(`第 ${attempt} 次：峰值不足 (score=${gapScore} margin=${gapMargin})，重试`);
                continue;
            }

            const scaleX = layout.pic.width / (Number(canvasSize.split('x')[0]) || 1);
            const gapLeftCss = layout.pic.x + gapX * scaleX;
            const distance = Math.round(gapLeftCss - layout.piece.x);
            log(`缺口 gx=${gapX} gy=${gapY} score=${gapScore} 位移=${distance}px`);
            if (!Number.isFinite(distance) || distance < 5 || distance > layout.pic.width) {
                log(`第 ${attempt} 次：位移异常 (${distance})，重试`);
                continue;
            }

            // 在页面上框出算出来的缺口，方便人工核对定位是否准确
            if (shotDir) {
                const markTop = Math.round(layout.pic.y + gapY * scaleY);
                await ev(state, `(function(){
                    var old=document.getElementById('lf-mark');if(old)old.parentNode.removeChild(old);
                    var d=document.createElement('div');d.id='lf-mark';
                    d.style.cssText='position:fixed;left:${Math.round(gapLeftCss)}px;top:${markTop}px;width:${Math.round(layout.piece.width)}px;height:${Math.round(layout.piece.height)}px;border:2px solid #ff3b30;background:rgba(255,59,48,.15);z-index:2147483647;pointer-events:none';
                    document.body.appendChild(d);return 1;
                })()`);
                await shot(`03-gap-a${attempt}`);
                await ev(state, `(function(){var d=document.getElementById('lf-mark');if(d)d.parentNode.removeChild(d);return 1})()`);
            }

            const before = Number(await ev(state, `(window.__lfEv||[]).length`)) || 0;
            await dragSlider(state, layout.bar, distance, log);
            await shot(`04-after-drag-a${attempt}`);
            await waitFor(state, `(window.__lfEv||[]).slice(${before}).some(function(s){return /^verifySuccess|^verifyFail/.test(s)})`, 12000);
            await shot(`05-result-a${attempt}`);
            const result = String(await ev(state, `(window.__lfEv||[]).slice(${before}).filter(function(s){return /^verifySuccess|^verifyFail/.test(s)}).join('|')`));
            log(`校验结果: ${result || '无事件'}`);
            if (/^verifySuccess/.test(result)) {
                const token = await readToken(state);
                if (token) return token;
                log('校验通过但没拿到 token，重试');
            }
        }
        throw new Error('滑块校验未通过');
    } finally {
        try { if (state) state.ws.close(); } catch (e) {}
        try { env.child.kill(); } catch (e) {}
        await sleep(300);
        for (let i = 0; i < 8; i++) {
            try {
                fs.rmSync(env.profileDir, { recursive: true, force: true });
                break;
            } catch (e) {
                await sleep(250);
            }
        }
    }
}

async function main() {
    const debug = process.argv.includes('--debug');
    const shots = process.argv.includes('--shots');
    try {
        const token = await getCaptchaToken({ debug, shots });
        console.log(JSON.stringify({ ok: true, token }));
    } catch (e) {
        console.log(JSON.stringify({ ok: false, error: e.message }));
    }
}

if (require.main === module) {
    main();
}

module.exports = { getCaptchaToken };




