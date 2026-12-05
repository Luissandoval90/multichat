const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocketServer } = require('ws');
const { createObsHandler } = require('../src/obs-server');

const root = path.resolve(__dirname, '..');
const giftImageUrl = 'https://gifts.example/rose.png';
const localRose = 'assets/tiktok-gifts/5655.png';
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'multichat-gift-test-')));

async function until(check) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await wait(50);
  }
  assert.fail('The expected gift did not appear in time');
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const image = readFileSync(path.join(root, 'multichat.png'));
  let remoteRoseRequests = 0;
  session.defaultSession.protocol.handle('https', request => {
    if (request.url !== giftImageUrl) return new Response(null, { status: 404 });
    remoteRoseRequests++;
    return new Response(image, { headers: { 'Content-Type': 'image/png' } });
  });
  ipcMain.handle('load-config-file', () => null);
  ipcMain.handle('get-app-version', () => app.getVersion());
  ipcMain.handle('music-get-state', () => ({}));

  const server = http.createServer((req, res) => createObsHandler(root, server.address().port)(req, res));
  const sockets = new WebSocketServer({ server, path: '/ws' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const win = new BrowserWindow({
    show: false, width: 360, height: 550,
    webPreferences: { preload: path.join(root, 'preload.js'), backgroundThrottling: false },
  });
  win.webContents.debugger.attach('1.3');
  const setMotion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value }],
  });
  const run = code => win.webContents.executeJavaScript(code);
  const row = "document.querySelector('#chat-container .gift.platform-tiktok')";
  const rose = { platform: 'tiktok', nickname: 'Andrea', giftName: 'Rosa', giftImageLocalId: '5655', giftImageUrl, repeatCount: 4, diamondCount: 1 };
  const missing = {
    platform: 'tiktok', nickname: 'Luis', giftName: 'León',
    giftImageUrl: 'https://gifts.example/unavailable.png', amount: 'USD 30.00',
  };
  const other = { platform: 'youtube', nickname: 'Viewer', giftName: 'Super Chat', amount: 'USD 1.00' };
  const sendDesktop = gift => win.webContents.send('gift-message', gift);

  try {
    await win.loadFile(path.join(root, 'overlay.html'));
    await run("document.getElementById('setup-panel').classList.add('hidden')");
    await setMotion('no-preference');
    sendDesktop(rose);
    sendDesktop(missing);
    sendDesktop(other);
    await until(() => run(`${row}?.querySelector('img')?.naturalWidth > 0`));
    assert.match(await run(`${row}.textContent`), /Andrea\s+envió\s+Rosa\s+x4\s+4 monedas/);
    assert.equal(await run(`${row}.querySelector('img').getAttribute('src')`), localRose);
    assert.equal(remoteRoseRequests, 0, 'a bundled gift must load without contacting the CDN');
    const frames = await run(`${row}.querySelector('img').getAnimations()[0]?.effect.getKeyframes() || []`);
    assert.ok(frames.some(frame => frame.transform?.includes('translateY(-')), JSON.stringify(frames));
    await until(() => run("document.querySelector('.gift.platform-youtube')?.textContent.includes('USD 1.00')"));
    assert.deepEqual(await run("[...document.querySelectorAll('.msg.gift .gift-name-tag')].map(node => node.textContent)"), ['Rosa', 'León', 'Super Chat']);
    assert.doesNotMatch(await run("document.getElementById('chat-container').textContent"), /USD 30\.00/);
    assert.equal(await run("Boolean(document.getElementById('gift-alert-container'))"), false);
    await until(() => run("document.querySelectorAll('.msg.gift .gift-preview-box').length === 1"));
    await run(`${row}.querySelector('.pin-btn').click()`);
    assert.match(await run("document.getElementById('pinned-message-container').textContent"), /4 monedas/);
    console.log('PASS: MultiChat renders falling images in chat order and shows TikTok values in coins only');

    await setMotion('reduce');
    sendDesktop({ ...rose, repeatCount: 1, giftName: 'Otra rosa' });
    const lastGift = "Array.from(document.querySelectorAll('.msg.gift.platform-tiktok')).at(-1)";
    await until(() => run(`${lastGift}?.textContent.includes('Otra rosa') && ${lastGift}.querySelector('img')?.naturalWidth > 0`));
    assert.match(await run(`${lastGift}.textContent`), /1 moneda\b/);
    assert.equal(await run(`${lastGift}.querySelector('img').getAnimations().length`), 0);
    console.log('PASS: reduced motion shows the image and coin value without a fall');

    const connected = new Promise(resolve => sockets.once('connection', resolve));
    await win.loadURL(`http://127.0.0.1:${server.address().port}/obs.html`);
    const socket = await Promise.race([connected, wait(4000).then(() => assert.fail('OBS did not connect'))]);
    await setMotion('no-preference');
    socket.send(JSON.stringify({ type: 'gift', data: rose }));
    await until(() => run(`${row}?.querySelector('img')?.naturalWidth > 0`));
    assert.equal(await run(`${row}.querySelector('img').getAnimations().length`), 0);
    assert.equal(await run("Boolean(document.getElementById('gift-alert-container'))"), false);
    console.log('PASS: OBS receives the existing gift message without a gift alert or fall');
  } finally {
    win.destroy();
    sockets.close();
    server.close();
  }
}).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
