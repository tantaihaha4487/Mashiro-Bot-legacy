const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { Collection, EmbedBuilder } = require('discord.js');

// Synthetic IDs only; never read the real config.json.
const FAKE_ROLE_ID = '100000000000000001';
const FAKE_CHANNEL_ID = '100000000000000002';
const FAKE_GUILD_ID = '100000000000000003';
const FAKE_MEMBER_ID = '100000000000000004';

const eventPath = path.join(__dirname, '..', 'src', 'events', 'guildMemberAdd.js');
const bannerPath = path.join(__dirname, '..', 'src', 'utils', 'profileBannerGenerater.js');
const fakeConfigPath = path.join(__dirname, '__fake_config__.json');

// Route the event's config.json require to an in-memory stub, then restore
// the resolver and cache so shared-process runs aren't polluted.
const originalResolve = Module._resolveFilename;
const previousCache = new Map(
    [fakeConfigPath, bannerPath, eventPath].map((p) => [p, require.cache[p]]),
);
let bannerImpl;
let execute;
try {
    Module._resolveFilename = function (request, parent, ...rest) {
        if (request === '../../config.json' && parent && parent.filename === eventPath) {
            return fakeConfigPath;
        }
        return originalResolve.call(this, request, parent, ...rest);
    };
    const fakeConfig = new Module(fakeConfigPath);
    fakeConfig.filename = fakeConfigPath;
    fakeConfig.loaded = true;
    fakeConfig.exports = { MEMBER_ROLE_ID: FAKE_ROLE_ID };
    require.cache[fakeConfigPath] = fakeConfig;

    // Stub the banner generator so no canvas/network work happens here.
    const bannerStub = new Module(bannerPath);
    bannerStub.filename = bannerPath;
    bannerStub.loaded = true;
    bannerStub.exports = { generateBanner: (...args) => bannerImpl(...args) };
    require.cache[bannerPath] = bannerStub;

    // Force a fresh load so the event binds these stubs.
    delete require.cache[eventPath];
    ({ execute } = require(eventPath));
} finally {
    Module._resolveFilename = originalResolve;
    for (const [p, prev] of previousCache) {
        if (prev === undefined) delete require.cache[p];
        else require.cache[p] = prev;
    }
}

test('resolver and module cache are restored after load', () => {
    assert.equal(Module._resolveFilename, originalResolve);
    for (const [p, prev] of previousCache) assert.equal(require.cache[p], prev);
});

const BANNER = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function makeMember({ role = true, roleAdd, channel = true, channelSend, icon = 'https://cdn.example.invalid/icon.png' } = {}) {
    const sent = [];
    const added = [];
    const roles = new Collection();
    const memberRole = { id: FAKE_ROLE_ID, name: 'Member' };
    if (role) roles.set(FAKE_ROLE_ID, memberRole);

    const channels = new Collection();
    if (channel) {
        channels.set(FAKE_CHANNEL_ID, {
            id: FAKE_CHANNEL_ID,
            send: channelSend ?? (async (payload) => { sent.push(payload); }),
        });
    }

    const member = {
        id: FAKE_MEMBER_ID,
        user: { tag: 'tester#0001' },
        displayAvatarURL: () => 'https://cdn.example.invalid/avatar.webp',
        guild: {
            id: FAKE_GUILD_ID,
            name: 'Test Guild',
            memberCount: 42,
            systemChannelId: FAKE_CHANNEL_ID,
            iconURL: () => icon,
            roles: { cache: roles },
            channels: { cache: channels },
        },
        roles: {
            add: roleAdd ?? (async (r) => { added.push(r); }),
        },
    };
    return { member, sent, added, memberRole };
}

beforeEach(() => {
    bannerImpl = async () => BANNER;
    mock.method(console, 'warn', () => {});
    mock.method(console, 'error', () => {});
});

afterEach(() => mock.restoreAll());

test('success: adds role, sends embed then banner', async () => {
    const { member, sent, added, memberRole } = makeMember();
    await execute(member);

    assert.deepEqual(added, [memberRole]);
    assert.equal(sent.length, 2);
    const [embed] = sent[0].embeds;
    assert.ok(embed instanceof EmbedBuilder);
    assert.equal(embed.data.color, 0xf9c6cf);
    assert.equal(embed.data.title, 'Welcome to Test Guild');
    assert.deepEqual(JSON.parse(JSON.stringify(embed.data.author)), { name: 'Test Guild', icon_url: 'https://cdn.example.invalid/icon.png' });
    assert.equal(embed.data.description, 'ยินดีต้อนรับ tester#0001 สู่ Test Guild');
    assert.deepEqual(embed.data.fields, [
        { name: '✿ User ↷', value: `<@${FAKE_MEMBER_ID}>`, inline: true },
        { name: '✿ Member Count ↷', value: '42', inline: true },
    ]);
    assert.deepEqual(sent[1], { files: [BANNER] });
});

test('null guild icon omits iconURL', async () => {
    const { member, sent } = makeMember({ icon: null });
    await execute(member);
    assert.deepEqual(JSON.parse(JSON.stringify(sent[0].embeds[0].data.author)), { name: 'Test Guild' });
});

test('missing configured role is skipped, welcome still sent', async () => {
    const { member, sent, added } = makeMember({ role: false });
    await execute(member);
    assert.equal(added.length, 0);
    assert.equal(sent.length, 2);
    assert.equal(console.warn.mock.callCount(), 1);
});

test('rejected role add is caught, welcome still sent', async () => {
    const { member, sent } = makeMember({ roleAdd: async () => { throw new Error('Missing Permissions'); } });
    await execute(member);
    assert.equal(sent.length, 2);
    assert.equal(console.error.mock.callCount(), 1);
});

test('missing system channel still adds role', async () => {
    const { member, added, memberRole } = makeMember({ channel: false });
    member.guild.systemChannelId = null;
    await execute(member);
    assert.deepEqual(added, [memberRole]);
});

test('non-sendable system channel still adds role', async () => {
    const { member, added, memberRole } = makeMember();
    member.guild.channels.cache.set(FAKE_CHANNEL_ID, { id: FAKE_CHANNEL_ID });
    await execute(member);
    assert.deepEqual(added, [memberRole]);
});

test('rejected sends are caught and role still added', async () => {
    const { member, added, memberRole } = makeMember({ channelSend: async () => { throw new Error('Missing Access'); } });
    await execute(member);
    assert.deepEqual(added, [memberRole]);
    assert.equal(console.error.mock.callCount(), 2);
});

test('banner generation rejection keeps embed and role', async () => {
    bannerImpl = async () => { throw new Error('encode failed'); };
    const { member, sent, added } = makeMember();
    await execute(member);
    assert.equal(added.length, 1);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].embeds);
});

for (const [label, value] of [['zero-byte', Buffer.alloc(0)], ['non-buffer', 'not a buffer'], ['undefined', undefined]]) {
    test(`${label} banner is not attached`, async () => {
        bannerImpl = async () => value;
        const { member, sent } = makeMember();
        await execute(member);
        assert.equal(sent.length, 1);
        assert.ok(sent[0].embeds);
    });
}
