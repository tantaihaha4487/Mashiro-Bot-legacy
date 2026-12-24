// Offline regression tests for issue #1:
// "GoogleGenerativeAIError: Each Content should have at least one part".
// No real key, network, provider call or Discord is used.

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');

// Fixture key only, never a real secret.
process.env.AI_API_KEY = 'test-dummy-key';

const { GoogleGenerativeAI, GenerativeModel } = require('@google/generative-ai');
const { generativeAITextOnly, normalizeTextHistory } = require('../src/utils/AI/genAI');
const { textOnlyChatHistory } = require('../src/utils/prompt');

const EXACT_ERROR = /^\[GoogleGenerativeAI Error\]: Each Content should have at least one part$/;

// Any real network request fails the test unless a test replaces fetch itself.
const realFetch = globalThis.fetch;
beforeEach(() => {
    globalThis.fetch = async () => { throw new Error('Network is not allowed in tests'); };
    mock.method(console, 'error', () => {});
    mock.method(console, 'warn', () => {});
});
afterEach(() => {
    mock.restoreAll();
    globalThis.fetch = realFetch;
});

function sdkStartChat(history) {
    return new GoogleGenerativeAI('test-dummy-key')
        .getGenerativeModel({ model: 'gemini-pro' })
        .startChat({ history });
}

function deepFreeze(value) {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
    }
    return value;
}

const user = text => ({ role: 'user', parts: [{ text }] });
const model = text => ({ role: 'model', parts: [{ text }] });

// Stub sendMessage on real SDK chat sessions; startChat still runs SDK validation.
function stubChat(t, sendMessage) {
    const calls = [];
    const startChat = GenerativeModel.prototype.startChat;
    t.mock.method(GenerativeModel.prototype, 'startChat', function (params) {
        calls.push({ model: this.model, history: params.history });
        const chat = startChat.call(this, params);
        chat.sendMessage = request => sendMessage(request, chat);
        return chat;
    });
    return calls;
}

const reply = text => ({ response: { text: () => text } });

test('seed history is valid and preserved byte for byte', () => {
    const before = JSON.stringify(textOnlyChatHistory);
    const history = normalizeTextHistory(textOnlyChatHistory);

    assert.deepEqual(history, textOnlyChatHistory);
    assert.notEqual(history, textOnlyChatHistory);
    history.forEach((content, i) => {
        assert.notEqual(content, textOnlyChatHistory[i]);
        assert.notEqual(content.parts, textOnlyChatHistory[i].parts);
    });
    assert.doesNotThrow(() => sdkStartChat(history));
    assert.equal(JSON.stringify(textOnlyChatHistory), before);
});

test('real SDK rejects a model turn with parts: [] and normalized history is accepted', () => {
    const broken = [...textOnlyChatHistory, user('hi'), { role: 'model', parts: [] }];

    assert.throws(() => sdkStartChat(broken), { message: EXACT_ERROR });

    const history = normalizeTextHistory(broken);
    assert.deepEqual(history, textOnlyChatHistory);
    assert.doesNotThrow(() => sdkStartChat(history));
});

test('real SDK rejects user parts: [], orphan model and consecutive user turns', () => {
    assert.throws(() => sdkStartChat([{ role: 'user', parts: [] }]), { message: EXACT_ERROR });
    assert.throws(() => sdkStartChat([model('orphan')]), /First content should be with role 'user'/);
    assert.throws(() => sdkStartChat([user('a'), user('b'), model('c')]), /can't follow 'user'/);
});

test('mixed valid and invalid turns keep only complete consecutive pairs', () => {
    const history = [
        model('orphan model first'),
        user('u1'), model('m1'),
        user('u2'), { role: 'model' },
        user('u3'), { role: 'model', parts: 'not an array' },
        user('dangling before gap'), null, model('after gap'),
        user('u4'), { role: 'user', parts: [{ text: 'u5' }] }, model('m5'),
        user('u6'), { role: 'function', parts: [{ functionResponse: { name: 'f', response: {} } }] },
        user('u7'), { role: 'model', parts: [{ text: '   ' }, { text: 42 }, null, { functionCall: { name: 'f', args: {} } }] },
        { role: 'user', parts: [{ text: '' }, 'raw string', { text: null }, { text: 'u8' }, { inlineData: { mimeType: 'image/png', data: 'AA==' } }] },
        { role: 'model', parts: [{ text: 'm8' }] },
        { role: 'system', parts: [{ text: 'unsupported' }] }, model('m9'),
        user('trailing user'),
    ];

    assert.deepEqual(normalizeTextHistory(history), [
        user('u1'), model('m1'),
        user('u5'), model('m5'),
        user('u8'), model('m8'),
    ]);
    assert.doesNotThrow(() => sdkStartChat(normalizeTextHistory(history)));
});

test('missing, malformed or fully invalid history becomes empty', () => {
    for (const history of [undefined, null, 'text', 42, {}, [], [null], [user('only user')], [{ role: 'user', parts: [] }, model('m')]]) {
        assert.deepEqual(normalizeTextHistory(history), []);
    }
    assert.doesNotThrow(() => sdkStartChat([]));
});

test('multi-part text is preserved exactly, including whitespace', () => {
    const history = [
        { role: 'user', parts: [{ text: '  first line\n' }, { text: 'second ' }] },
        { role: 'model', parts: [{ text: '\tanswer ' }, { text: ' more  ' }] },
    ];

    assert.deepEqual(normalizeTextHistory(history), history);
});

test('normalization does not mutate input and is idempotent', () => {
    const history = deepFreeze([user('u1'), { role: 'model', parts: [] }, user('u2'), model('m2')]);
    const before = JSON.stringify(history);

    const once = normalizeTextHistory(history);
    assert.deepEqual(normalizeTextHistory(once), once);
    assert.equal(JSON.stringify(history), before);

    once[0].parts[0].text = 'changed';
    once.push(user('extra'));
    assert.equal(JSON.stringify(history), before);
});

test('generativeAITextOnly sends normalized history to startChat and keeps gemini-pro', async t => {
    const sent = [];
    const calls = stubChat(t, async request => {
        sent.push(request);
        return reply('hello');
    });
    const history = [...textOnlyChatHistory, user('hi'), { role: 'model', parts: [] }];
    const before = JSON.stringify(history);

    assert.equal(await generativeAITextOnly('question', history), 'hello');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, 'models/gemini-pro');
    assert.notEqual(calls[0].history, history);
    assert.deepEqual(calls[0].history, textOnlyChatHistory);
    assert.deepEqual(sent, ['question']);
    assert.equal(JSON.stringify(history), before);
});

test('SDK history mutation cannot corrupt caller history or the next call', async t => {
    let turn = 0;
    const calls = stubChat(t, async (request, chat) => {
        turn++;
        if (turn === 1) {
            // Same pushes the SDK makes for a candidate without content.
            const history = await chat.getHistory();
            history.push({ role: 'user', parts: [{ text: request }] }, { parts: [], role: 'model' });
            return reply('');
        }
        return reply('second answer');
    });
    const history = textOnlyChatHistory.map(content => ({ role: content.role, parts: content.parts.map(part => ({ ...part })) }));
    const before = JSON.stringify(history);

    assert.equal(await generativeAITextOnly('first', history), undefined);
    assert.equal(JSON.stringify(history), before);

    assert.equal(await generativeAITextOnly('second', history), 'second answer');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].history, textOnlyChatHistory);
});

test('real SDK sendMessage with mocked fetch: content-less candidate no longer breaks the next call', async () => {
    const requests = [];
    globalThis.fetch = async (url, options) => {
        requests.push(JSON.parse(options.body));
        const candidate = requests.length === 1
            ? { index: 0, finishReason: 'STOP' }
            : { index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'ok' }] } };
        return { ok: true, json: async () => ({ candidates: [candidate] }) };
    };

    // Without the fix the SDK pushes { parts: [], role: 'model' } into the shared array.
    const shared = [user('u1'), model('m1')];
    await sdkStartChat(shared).sendMessage('hi');
    assert.deepEqual(shared[shared.length - 1], { parts: [], role: 'model' });
    assert.throws(() => sdkStartChat(shared), { message: EXACT_ERROR });

    const history = [user('u1'), model('m1')];
    requests.length = 0;
    assert.equal(await generativeAITextOnly('hi', history), undefined);
    assert.deepEqual(history, [user('u1'), model('m1')]);
    assert.equal(await generativeAITextOnly('again', history), 'ok');
    assert.deepEqual(requests[1].contents, [user('u1'), model('m1'), user('again')]);
});

test('blank or non-string prompt returns undefined without starting a chat', async t => {
    const calls = stubChat(t, async () => reply('never'));

    for (const prompt of ['', '   \n', undefined, null, 42, ['text'], { text: 'x' }]) {
        assert.equal(await generativeAITextOnly(prompt, textOnlyChatHistory), undefined);
    }
    assert.equal(calls.length, 0);
});

test('blank, non-string or failing response returns undefined', async t => {
    const responses = [
        reply(''),
        reply('   \n'),
        reply(undefined),
        reply(42),
        { response: { text: () => { throw new Error('blocked'); } } },
    ];
    stubChat(t, async () => responses.shift());

    for (let i = 0; i < 5; i++) {
        assert.equal(await generativeAITextOnly('question', textOnlyChatHistory), undefined);
    }
});
