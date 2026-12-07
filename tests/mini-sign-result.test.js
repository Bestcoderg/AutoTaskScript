'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'wx_mini', 'sudojia_longfor.js'), 'utf8');
const first = source.slice(source.indexOf('async function main()'), source.indexOf(' * 获取用户信息') - 4);
const second = source.slice(source.indexOf('async function sign()'), source.indexOf(' * 签到抽奖') - 4);

async function exerciseSign(response) {
    let signCalls = 0;
    let lotteryCalls = 0;
    const lines = [];
    await vm.runInNewContext(`${first}\n${second}\nmain()`, {
        console: { log: line => lines.push(line), error() {} },
        message: '', baseUrl: 'https://unused.invalid', ACTIVITY_NO_SIGN: 'fixture',
        $: { async wait() {} },
        sudojia: {
            getRandomWait: () => 0,
            async sendRequest() {
                signCalls++;
                if (response instanceof Error) throw response;
                return response;
            },
        },
        getUserInfo() {},
        prepareHeaders: () => ({}),
        lotterySign() { lotteryCalls++; },
        lottery() { lotteryCalls++; },
    });
    return { signCalls, lotteryCalls, output: lines.join('\r\n') };
}

test('mini sign uses structured outcomes; verification rejection stops follow-up lottery calls', async () => {
    const observed = await exerciseSign({ code: 8040012, message: 'fixture' });
    assert.deepEqual(observed, { signCalls: 1, lotteryCalls: 0, output: '[MINI-SIGN] rejected 8040012' });
    const wrapped = await exerciseSign(Object.assign(new Error('fixture'), { response: { data: { code: '8040016' } } }));
    assert.deepEqual(wrapped, { signCalls: 1, lotteryCalls: 0, output: '[MINI-SIGN] rejected 8040016' });
    const signed = await exerciseSign({ code: '0000', data: { is_popup: 1, reward_info: [{ reward_num: 5 }] } });
    assert.match(signed.output, /^\[MINI-SIGN\] signed 5\r\n签到成功！成长值\+5$/);
    assert.equal(signed.lotteryCalls, 2);
    const already = await exerciseSign({ code: '0000', data: { is_popup: 0 } });
    assert.match(already.output, /^\[MINI-SIGN\] already-signed\r\n今日已签到$/);
    const invalid = await exerciseSign({ code: '0000' });
    assert.equal(invalid.output, '[MINI-SIGN] error');
});

test('PowerShell wrapper classifies business results, not incidental lottery text or process success', () => {
    const fixtures = [
        ['[MINI-SIGN] rejected 8040012\r\n抽奖签到成功', 0, '[X] SIGN VERIFICATION REJECTED'],
        ['[MINI-SIGN] rejected 8040016', 0, '[X] MANUAL VERIFICATION REQUIRED'],
        ['[MINI-SIGN] rejected 10002', 0, '[X] TOKEN EXPIRED'],
        ['[MINI-SIGN] rejected 9999\r\nlottery: ENOTFOUND', 0, '[X] SIGN API REJECTED'],
        ['[MINI-SIGN] error\r\nETIMEDOUT', 0, '[X] NETWORK ERROR'],
        ['[MINI-SIGN] signed 5', 0, '[OK] sign success (new)'],
        ['[MINI-SIGN] already-signed', 0, '[OK] already signed today'],
        ['[MINI-SIGN] signed 5\r\n[MINI-SIGN] rejected 8040012', 0, '[X] SIGN VERIFICATION REJECTED'],
        ['抽奖签到成功', 0, '[?] UNKNOWN'],
        ['', 1, '[X] SCRIPT CRASHED'],
    ];
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::InputEncoding = [Text.Encoding]::UTF8',
        '$fixtures = [Console]::In.ReadToEnd() | ConvertFrom-Json',
        '$results = foreach ($fixture in $fixtures) { & $env:MINI_FIXTURE_CLASSIFIER -Output $fixture.output -NodeExit $fixture.exitCode }',
        'ConvertTo-Json -InputObject @($results) -Compress',
    ].join('; ')], {
        input: JSON.stringify(fixtures.map(([output, exitCode]) => ({ output, exitCode }))),
        env: { ...process.env, MINI_FIXTURE_CLASSIFIER: path.join(root, 'get-longfor-mini-result.ps1') },
        encoding: 'utf8', windowsHide: true,
    });
    assert.equal(run.status, 0, run.stderr || String(run.error));
    const results = JSON.parse(run.stdout);
    assert.deepEqual(results.map(result => result.Status), fixtures.map(fixture => fixture[2]));
    assert.equal(results[5].Detail, 'growth +5');
});
