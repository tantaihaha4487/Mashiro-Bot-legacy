const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const canvasModule = require('@napi-rs/canvas');

const bannerPath = path.join(__dirname, '..', 'src', 'utils', 'profileBannerGenerater.js');

// Synthetic local avatar; no network access.
function writeFakeAvatar(dir) {
    const canvas = canvasModule.createCanvas(64, 64);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f9c6cf';
    ctx.fillRect(0, 0, 64, 64);
    const file = path.join(dir, 'avatar.png');
    fs.writeFileSync(file, canvas.toBuffer('image/png'));
    return file;
}

function loadFresh() {
    delete require.cache[bannerPath];
    return require(bannerPath);
}

test('renders a JPEG banner independent of cwd', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'banner-test-'));
    const cwd = process.cwd();
    t.after(() => {
        process.chdir(cwd);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const avatar = writeFakeAvatar(dir);
    process.chdir(dir);

    const { generateBanner } = loadFresh();
    const buffer = await generateBanner(avatar);

    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.length > 0);
    assert.equal(buffer[0], 0xff);
    assert.equal(buffer[1], 0xd8);
});

test('missing avatar returns empty buffer', async (t) => {
    mock.method(console, 'error', () => {});
    t.after(() => mock.restoreAll());
    const { generateBanner } = loadFresh();
    const buffer = await generateBanner(path.join(os.tmpdir(), 'does-not-exist-avatar.png'));
    assert.equal(buffer.length, 0);
});

test('async encode rejection is caught and returns empty buffer', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'banner-test-'));
    t.after(() => {
        mock.restoreAll();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const avatar = writeFakeAvatar(dir);
    const originalCreate = canvasModule.createCanvas;
    mock.method(console, 'error', () => {});
    mock.method(canvasModule, 'createCanvas', (w, h) => {
        const canvas = originalCreate(w, h);
        canvas.encode = async () => { throw new Error('encode failed'); };
        return canvas;
    });

    const { generateBanner } = loadFresh();
    const buffer = await generateBanner(avatar);
    assert.ok(Buffer.isBuffer(buffer));
    assert.equal(buffer.length, 0);
    assert.equal(console.error.mock.callCount(), 1);
});
